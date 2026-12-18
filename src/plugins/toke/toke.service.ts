import { Injectable, Logger } from '@nestjs/common';
import {
    Administrator,
    AdministratorService,
    Channel,
    ChannelService,
    ConfigService,
    Country,
    CountryService,
    Customer,
    ForbiddenError,
    ID,
    isGraphQlErrorResult,
    LanguageCode,
    Order,
    OrderService,
    PaymentMethod,
    PaymentMethodService,
    RequestContext,
    RequestContextService,
    Role,
    RoleService,
    ShippingMethod,
    ShippingMethodService,
    TransactionalConnection,
    User,
    UserInputError,
    Zone,
    ZoneService,
} from '@vendure/core';
import { Permission } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { Between, In, IsNull, Like, Not } from 'typeorm';
import {
    CASH_ON_DELIVERY_CODE,
    COURIER_ROLE_CODE,
    KINSHASA_SHIPPING_CODE,
    courierPermission,
    detectCommune,
    normText,
    phoneE164,
    phoneKey,
} from './constants';

const ORDER_RELATIONS = [
    'lines',
    'lines.productVariant',
    'lines.productVariant.translations',
    'channels',
    'channels.seller',
    'payments',
    'fulfillments',
    'customer',
    'shippingLines',
];

/** Commande « à plat », facile à afficher dans l’app (admin et livreur). */
export type TokeDelivery = {
    id: ID;
    code: string;
    state: string;
    placedAt: Date | null;
    totalWithTax: number;
    currencyCode: string;
    restaurantName: string;
    restaurantChannel: string;
    restaurantPhone: string | null;
    restaurantAddress: string | null;
    customerName: string;
    customerPhone: string;
    address: string;
    commune: string | null;
    landmark: string | null;
    note: string | null;
    lines: Array<{ name: string; quantity: number; lineTotal: number }>;
    restaurantStatus: string;
    deliveryStatus: string;
    courierId: string | null;
    courierName: string | null;
    courierPhone: string | null;
    cashCollected: number | null;
    acceptedAt: Date | null;
    readyAt: Date | null;
    pickedUpAt: Date | null;
    deliveredAt: Date | null;
};

export type TokeCourier = {
    id: ID;
    firstName: string;
    lastName: string;
    phone: string;
    active: boolean;
    activeDeliveries: number;
};

@Injectable()
export class TokeService {
    private readonly logger = new Logger('TokePlugin');

    constructor(
        private connection: TransactionalConnection,
        private orderService: OrderService,
        private channelService: ChannelService,
        private paymentMethodService: PaymentMethodService,
        private shippingMethodService: ShippingMethodService,
        private roleService: RoleService,
        private administratorService: AdministratorService,
        private requestContextService: RequestContextService,
        private configService: ConfigService,
        private countryService: CountryService,
        private zoneService: ZoneService,
    ) {}

    /** Contexte « super-admin » pour les tâches automatiques (création du rôle livreur, etc.). */
    private async superAdminCtx() {
        const identifier = this.configService.authOptions.superadminCredentials.identifier;
        const ctx0 = await this.requestContextService.create({ apiType: 'admin' });
        const user = await this.connection.getRepository(ctx0, User).findOne({
            where: { identifier },
            relations: ['roles', 'roles.channels'],
        });
        return this.requestContextService.create({ apiType: 'admin', user: user ?? undefined });
    }

    /* =========================================================
       Mise en place automatique (au démarrage)
       ========================================================= */

    async ensureSetup() {
        const ctx = await this.superAdminCtx();
        const channels = await this.connection.getRepository(ctx, Channel).find();
        const channelIds = channels.map(c => c.id);

        // 1) Mode de paiement « à la livraison »
        let pm = await this.connection
            .getRepository(ctx, PaymentMethod)
            .findOne({ where: { code: CASH_ON_DELIVERY_CODE }, relations: ['channels'] });
        if (!pm) {
            pm = await this.paymentMethodService.create(ctx, {
                code: CASH_ON_DELIVERY_CODE,
                enabled: true,
                handler: { code: CASH_ON_DELIVERY_CODE, arguments: [] },
                translations: [
                    {
                        languageCode: LanguageCode.fr,
                        name: 'Paiement à la livraison',
                        description: 'Le client paie le livreur en espèces.',
                    },
                    {
                        languageCode: LanguageCode.en,
                        name: 'Cash on delivery',
                        description: 'The customer pays the courier in cash.',
                    },
                ],
            });
            pm = await this.connection
                .getRepository(ctx, PaymentMethod)
                .findOne({ where: { id: pm.id }, relations: ['channels'] });
            this.logger.log('Mode de paiement « à la livraison » créé');
        }
        const pmChannels = new Set((pm?.channels || []).map(c => String(c.id)));
        for (const channelId of channelIds) {
            if (pm && !pmChannels.has(String(channelId))) {
                await this.paymentMethodService.assignPaymentMethodsToChannel(ctx, {
                    paymentMethodIds: [pm.id],
                    channelId,
                });
            }
        }

        // 2) Mode de livraison « Kinshasa par zones »
        let sm = await this.connection
            .getRepository(ctx, ShippingMethod)
            .findOne({ where: { code: KINSHASA_SHIPPING_CODE }, relations: ['channels'] });
        if (!sm) {
            const created = await this.shippingMethodService.create(ctx, {
                code: KINSHASA_SHIPPING_CODE,
                fulfillmentHandler: 'manual-fulfillment',
                checker: {
                    code: 'default-shipping-eligibility-checker',
                    arguments: [{ name: 'orderMinimum', value: '0' }],
                },
                calculator: { code: KINSHASA_SHIPPING_CODE, arguments: [] },
                translations: [
                    {
                        languageCode: LanguageCode.fr,
                        name: 'Livraison Toke',
                        description: 'Livraison à domicile à Kinshasa',
                    },
                    {
                        languageCode: LanguageCode.en,
                        name: 'Toke delivery',
                        description: 'Home delivery in Kinshasa',
                    },
                ],
            });
            sm = await this.connection
                .getRepository(ctx, ShippingMethod)
                .findOne({ where: { id: created.id }, relations: ['channels'] });
            this.logger.log('Mode de livraison « Livraison Toke » créé');
        }
        const smChannels = new Set((sm?.channels || []).map(c => String(c.id)));
        for (const channelId of channelIds) {
            if (sm && !smChannels.has(String(channelId))) {
                await this.shippingMethodService.assignShippingMethodsToChannel(ctx, {
                    shippingMethodIds: [sm.id],
                    channelId,
                });
            }
        }

        // 3) Rôle « Livreur »
        await this.getOrCreateCourierRole(ctx, channelIds);

        // 4) Pays « RD Congo » (CD), nécessaire pour les adresses de livraison
        await this.ensureCongo(ctx);
    }

    private async ensureCongo(ctx: RequestContext) {
        const countryRepo = this.connection.getRepository(ctx, Country);
        let cd = await countryRepo.findOne({ where: { code: 'CD' } });
        if (!cd) {
            cd = await this.countryService.create(ctx, {
                code: 'CD',
                enabled: true,
                translations: [
                    { languageCode: LanguageCode.fr, name: 'RD Congo' },
                    { languageCode: LanguageCode.en, name: 'DR Congo' },
                ],
            });
            this.logger.log('Pays « RD Congo » créé');
        } else if (!cd.enabled) {
            await countryRepo.update({ id: cd.id }, { enabled: true });
        }
        // L’ajouter aux zones (taxe / livraison) par défaut des canaux, sinon l’adresse est refusée.
        const channels = await this.connection
            .getRepository(ctx, Channel)
            .find({ relations: ['defaultShippingZone', 'defaultTaxZone'] });
        const zoneIds = new Set<string>();
        for (const c of channels) {
            if (c.defaultShippingZone) zoneIds.add(String(c.defaultShippingZone.id));
            if (c.defaultTaxZone) zoneIds.add(String(c.defaultTaxZone.id));
        }
        for (const zoneId of zoneIds) {
            const zone = await this.connection
                .getRepository(ctx, Zone)
                .findOne({ where: { id: zoneId }, relations: ['members'] });
            if (zone && !zone.members.some(m => String(m.id) === String(cd!.id))) {
                await this.zoneService.addMembersToZone(ctx, { zoneId: zone.id, memberIds: [cd.id] });
                this.logger.log(`RD Congo ajoutée à la zone « ${zone.name} »`);
            }
        }
    }

    private async getOrCreateCourierRole(ctx: RequestContext, channelIds?: ID[]) {
        const repo = this.connection.getRepository(ctx, Role);
        let role = await repo.findOne({ where: { code: COURIER_ROLE_CODE }, relations: ['channels'] });
        if (!role) {
            const ids = channelIds ?? (await this.connection.getRepository(ctx, Channel).find()).map(c => c.id);
            role = await this.roleService.create(ctx, {
                code: COURIER_ROLE_CODE,
                description: 'Livreur Toke',
                permissions: [courierPermission.Permission as Permission],
                channelIds: ids,
            });
            this.logger.log('Rôle « Livreur » créé');
        }
        return role;
    }

    /* =========================================================
       Conversion d’une commande
       ========================================================= */

    private toDelivery(order: Order): TokeDelivery {
        const cf: any = (order as any).customFields || {};
        const addr: any = order.shippingAddress || {};
        const restaurantChannel =
            order.channels?.find(c => c.code !== DEFAULT_CHANNEL_CODE) ?? order.channels?.[0];
        const seller: any = restaurantChannel?.seller;

        const lines = (order.lines || []).map(l => {
            const v: any = l.productVariant;
            const tr =
                v?.translations?.find((t: any) => t.languageCode === LanguageCode.fr) ||
                v?.translations?.[0];
            return {
                name: tr?.name || v?.name || 'Article',
                quantity: l.quantity,
                lineTotal: (l as any).proratedLinePriceWithTax ?? l.linePriceWithTax ?? 0,
            };
        });

        const customerName =
            addr.fullName ||
            [order.customer?.firstName, order.customer?.lastName].filter(Boolean).join(' ') ||
            'Client';

        return {
            id: order.id,
            code: order.code,
            state: order.state,
            placedAt: order.orderPlacedAt ?? null,
            totalWithTax: order.totalWithTax,
            currencyCode: order.currencyCode,
            restaurantName:
                seller?.name && seller.name !== 'Default Seller'
                    ? seller.name
                    : prettify(restaurantChannel?.code || 'Restaurant'),
            restaurantChannel: restaurantChannel?.code || '',
            restaurantPhone: seller?.customFields?.phone ?? null,
            restaurantAddress:
                [seller?.customFields?.addressLine1, seller?.customFields?.commune].filter(Boolean).join(', ') ||
                null,
            customerName,
            customerPhone: addr.phoneNumber || order.customer?.phoneNumber || '',
            address:
                addr.city && !normText(addr.streetLine1).includes(normText(addr.city))
                    ? [addr.streetLine1, addr.city].filter(Boolean).join(', ')
                    : addr.streetLine1 || addr.city || '',
            commune: addr.city || detectCommune(addr.streetLine1) || null,
            landmark: addr.streetLine2 || null,
            note: cf.customerNote ?? null,
            lines,
            restaurantStatus: cf.restaurantStatus || 'received',
            deliveryStatus: cf.deliveryStatus || 'not_started',
            courierId: cf.courierId ?? null,
            courierName: cf.courierName ?? null,
            courierPhone: cf.courierPhone ?? null,
            cashCollected: cf.cashCollected ?? null,
            acceptedAt: cf.acceptedAt ?? null,
            readyAt: cf.readyAt ?? null,
            pickedUpAt: cf.pickedUpAt ?? null,
            deliveredAt: cf.deliveredAt ?? null,
        };
    }

    private async loadOrder(ctx: RequestContext, orderId: ID) {
        const order = await this.connection.getRepository(ctx, Order).findOne({
            where: { id: orderId },
            relations: ORDER_RELATIONS,
        });
        if (!order) throw new UserInputError('Commande introuvable');
        return order;
    }

    /* =========================================================
       Tableau de dispatch (admin)
       ========================================================= */

    async dispatchBoard(ctx: RequestContext, includeFinishedHours = 24): Promise<TokeDelivery[]> {
        const since = new Date(Date.now() - includeFinishedHours * 3600 * 1000);
        const orders = await this.connection.getRepository(ctx, Order).find({
            where: [
                {
                    orderPlacedAt: Not(IsNull()),
                    state: Not(In(['Delivered', 'Cancelled'])),
                },
                {
                    orderPlacedAt: Between(since, new Date()),
                    state: In(['Delivered', 'Cancelled']),
                },
            ],
            relations: ORDER_RELATIONS,
            order: { orderPlacedAt: 'DESC' },
            take: 300,
        });
        // Un gérant de restaurant (canal du restaurant) ne voit que ses commandes ;
        // le canal par défaut (Toke) voit tout.
        const isDefault = ctx.channel.code === DEFAULT_CHANNEL_CODE;
        return orders
            .filter(o => isDefault || o.channels?.some(c => String(c.id) === String(ctx.channelId)))
            .map(o => this.toDelivery(o));
    }

    async setRestaurantStatus(ctx: RequestContext, orderId: ID, status: string, reason?: string | null) {
        if (!['received', 'accepted', 'ready', 'rejected'].includes(status)) {
            throw new UserInputError('Statut restaurant invalide');
        }
        const order = await this.loadOrder(ctx, orderId);
        const patch: Record<string, any> = { restaurantStatus: status };
        if (status === 'accepted') patch.acceptedAt = new Date();
        if (status === 'ready') patch.readyAt = new Date();
        await this.patchOrder(ctx, order.id, patch);

        if (status === 'rejected' && order.state !== 'Cancelled') {
            const res = await this.orderService.cancelOrder(ctx, {
                orderId: order.id,
                reason: reason || 'Refusée par le restaurant',
                cancelShipping: true,
            });
            if (isGraphQlErrorResult(res)) throw new UserInputError(res.message);
        }
        return this.toDelivery(await this.loadOrder(ctx, orderId));
    }

    async cancel(ctx: RequestContext, orderId: ID, reason?: string | null) {
        const order = await this.loadOrder(ctx, orderId);
        if (order.state !== 'Cancelled') {
            const res = await this.orderService.cancelOrder(ctx, {
                orderId: order.id,
                reason: reason || 'Annulée par Toke',
                cancelShipping: true,
            });
            if (isGraphQlErrorResult(res)) throw new UserInputError(res.message);
        }
        return this.toDelivery(await this.loadOrder(ctx, orderId));
    }

    async assignCourier(ctx: RequestContext, orderId: ID, courierId: ID | null) {
        const order = await this.loadOrder(ctx, orderId);
        if (!courierId) {
            await this.patchOrder(ctx, order.id, {
                courierId: null,
                courierName: null,
                courierPhone: null,
                deliveryStatus: 'not_started',
            });
            return this.toDelivery(await this.loadOrder(ctx, orderId));
        }
        const courier = await this.findCourier(ctx, courierId);
        if (!courier) throw new UserInputError('Livreur introuvable');
        if (!(courier as any).customFields?.courierActive) {
            throw new UserInputError('Ce livreur est désactivé');
        }
        const cf: any = (order as any).customFields || {};
        await this.patchOrder(ctx, order.id, {
            courierId: String(courier.id),
            courierName: courier.firstName,
            courierPhone: (courier as any).customFields?.courierPhone || null,
            deliveryStatus: ['picked_up', 'delivered'].includes(cf.deliveryStatus)
                ? cf.deliveryStatus
                : 'assigned',
        });
        return this.toDelivery(await this.loadOrder(ctx, orderId));
    }

    /* =========================================================
       Livreurs
       ========================================================= */

    private async findCourier(ctx: RequestContext, id: ID) {
        return this.connection.getRepository(ctx, Administrator).findOne({
            where: { id, deletedAt: IsNull() },
            relations: ['user'],
        });
    }

    async listCouriers(ctx: RequestContext): Promise<TokeCourier[]> {
        const admins = await this.connection.getRepository(ctx, Administrator).find({
            where: { deletedAt: IsNull(), customFields: { isCourier: true } as any },
            order: { firstName: 'ASC' },
        });
        const active = await this.connection.getRepository(ctx, Order).find({
            where: {
                state: Not(In(['Delivered', 'Cancelled'])),
                customFields: { deliveryStatus: In(['assigned', 'picked_up']) } as any,
            },
        });
        const counts = new Map<string, number>();
        for (const o of active) {
            const id = (o as any).customFields?.courierId;
            if (id) counts.set(String(id), (counts.get(String(id)) || 0) + 1);
        }
        return admins.map(a => ({
            id: a.id,
            firstName: a.firstName,
            lastName: a.lastName,
            phone: (a as any).customFields?.courierPhone || '',
            active: !!(a as any).customFields?.courierActive,
            activeDeliveries: counts.get(String(a.id)) || 0,
        }));
    }

    async createCourier(
        ctx: RequestContext,
        input: { firstName: string; lastName: string; phone: string; password: string },
    ) {
        const phone = phoneE164(input.phone);
        if (!phone) throw new UserInputError('Numéro de téléphone invalide');
        if (!input.password || input.password.length < 6) {
            throw new UserInputError('Le mot de passe doit contenir au moins 6 caractères');
        }
        const identifier = phone.replace('+', '');
        const existing = await this.connection
            .getRepository(ctx, Administrator)
            .findOne({ where: { emailAddress: identifier, deletedAt: IsNull() } });
        if (existing) throw new UserInputError('Un livreur avec ce numéro existe déjà');

        const role = await this.getOrCreateCourierRole(ctx);
        const admin = await this.administratorService.create(ctx, {
            emailAddress: identifier,
            firstName: input.firstName.trim(),
            lastName: (input.lastName || '').trim() || '-',
            password: input.password,
            roleIds: [role.id],
            customFields: { isCourier: true, courierActive: true, courierPhone: phone },
        } as any);
        return (await this.listCouriers(ctx)).find(c => String(c.id) === String(admin.id))!;
    }

    async setCourierActive(ctx: RequestContext, id: ID, active: boolean) {
        const courier = await this.findCourier(ctx, id);
        if (!courier || !(courier as any).customFields?.isCourier) {
            throw new UserInputError('Livreur introuvable');
        }
        await this.connection
            .getRepository(ctx, Administrator)
            .update({ id: courier.id }, { customFields: { courierActive: active } as any });
        return (await this.listCouriers(ctx)).find(c => String(c.id) === String(id))!;
    }

    async resetCourierPassword(ctx: RequestContext, id: ID, password: string) {
        if (!password || password.length < 6) {
            throw new UserInputError('Le mot de passe doit contenir au moins 6 caractères');
        }
        const courier = await this.findCourier(ctx, id);
        if (!courier || !(courier as any).customFields?.isCourier) {
            throw new UserInputError('Livreur introuvable');
        }
        await this.administratorService.update(ctx, { id: courier.id, password });
        return true;
    }

    /** Argent encaissé par livreur sur une période. */
    async cashSummary(ctx: RequestContext, from: Date, to: Date) {
        const orders = await this.connection.getRepository(ctx, Order).find({
            where: { customFields: { deliveredAt: Between(from, to) } as any },
        });
        const couriers = await this.listCouriers(ctx);
        const byId = new Map<string, { deliveries: number; cashCollected: number; expected: number }>();
        for (const o of orders) {
            const cf: any = (o as any).customFields || {};
            if (!cf.courierId) continue;
            const row = byId.get(String(cf.courierId)) || { deliveries: 0, cashCollected: 0, expected: 0 };
            row.deliveries += 1;
            row.cashCollected += Number(cf.cashCollected || 0);
            row.expected += o.totalWithTax;
            byId.set(String(cf.courierId), row);
        }
        return couriers.map(c => ({
            courierId: c.id,
            courierName: `${c.firstName} ${c.lastName === '-' ? '' : c.lastName}`.trim(),
            deliveries: byId.get(String(c.id))?.deliveries || 0,
            cashCollected: byId.get(String(c.id))?.cashCollected || 0,
            expected: byId.get(String(c.id))?.expected || 0,
        }));
    }

    /* =========================================================
       Espace livreur
       ========================================================= */

    async getCurrentCourier(ctx: RequestContext) {
        if (!ctx.activeUserId) throw new ForbiddenError();
        const admin = await this.connection.getRepository(ctx, Administrator).findOne({
            where: { user: { id: ctx.activeUserId }, deletedAt: IsNull() },
        });
        const cf: any = (admin as any)?.customFields || {};
        if (!admin || !cf.isCourier) throw new ForbiddenError();
        if (!cf.courierActive) throw new UserInputError('Votre compte livreur est désactivé');
        return admin;
    }

    async myDeliveries(ctx: RequestContext) {
        const me = await this.getCurrentCourier(ctx);
        const since = new Date(Date.now() - 24 * 3600 * 1000);
        const orders = await this.connection.getRepository(ctx, Order).find({
            where: [
                {
                    customFields: { courierId: String(me.id) } as any,
                    state: Not(In(['Delivered', 'Cancelled'])),
                },
                {
                    customFields: { courierId: String(me.id), deliveredAt: Between(since, new Date()) } as any,
                },
            ],
            relations: ORDER_RELATIONS,
            order: { orderPlacedAt: 'ASC' },
            take: 100,
        });
        return {
            courierName: me.firstName,
            deliveries: orders.map(o => this.toDelivery(o)),
        };
    }

    async courierUpdate(
        ctx: RequestContext,
        orderId: ID,
        status: 'picked_up' | 'delivered' | 'failed',
        cashCollected?: number | null,
        note?: string | null,
    ) {
        const me = await this.getCurrentCourier(ctx);
        const order = await this.loadOrder(ctx, orderId);
        const cf: any = (order as any).customFields || {};
        if (String(cf.courierId) !== String(me.id)) throw new ForbiddenError();
        if (order.state === 'Cancelled') throw new UserInputError('Cette commande a été annulée');

        if (status === 'picked_up') {
            await this.patchOrder(ctx, order.id, { deliveryStatus: 'picked_up', pickedUpAt: new Date() });
        } else if (status === 'failed') {
            await this.patchOrder(ctx, order.id, {
                deliveryStatus: 'failed',
                courierNote: (note || '').slice(0, 500) || null,
            });
        } else if (status === 'delivered') {
            if (cashCollected == null || !Number.isFinite(cashCollected) || cashCollected < 0) {
                throw new UserInputError('Indiquez le montant encaissé');
            }
            await this.patchOrder(ctx, order.id, {
                deliveryStatus: 'delivered',
                cashCollected: Math.round(cashCollected),
                deliveredAt: new Date(),
                courierNote: (note || '').slice(0, 500) || null,
            });
            await this.completeOrder(ctx, order.id, me.firstName);
        } else {
            throw new UserInputError('Statut invalide');
        }
        return this.toDelivery(await this.loadOrder(ctx, orderId));
    }

    /** Règle le paiement et passe la commande à « Livrée ». */
    private async completeOrder(ctx: RequestContext, orderId: ID, courierName: string) {
        let order = await this.loadOrder(ctx, orderId);
        for (const p of order.payments || []) {
            if (p.state === 'Authorized') {
                const res = await this.orderService.settlePayment(ctx, p.id);
                if (isGraphQlErrorResult(res)) this.logger.warn(`settlePayment: ${res.message}`);
            }
        }
        order = await this.loadOrder(ctx, orderId);
        let fulfillments = await this.orderService.getOrderFulfillments(ctx, order);
        if (!fulfillments.length) {
            const res = await this.orderService.createFulfillment(ctx, {
                lines: order.lines.map(l => ({ orderLineId: l.id, quantity: l.quantity })),
                handler: {
                    code: 'manual-fulfillment',
                    arguments: [
                        { name: 'method', value: 'Livreur Toke' },
                        { name: 'trackingCode', value: courierName },
                    ],
                },
            });
            if (isGraphQlErrorResult(res)) {
                this.logger.warn(`createFulfillment: ${res.message}`);
                return;
            }
            fulfillments = await this.orderService.getOrderFulfillments(ctx, order);
        }
        for (const f of fulfillments) {
            for (const state of ['Shipped', 'Delivered'] as const) {
                const current = (await this.orderService.getOrderFulfillments(ctx, order)).find(
                    x => x.id === f.id,
                );
                if (!current || current.state === 'Delivered' || current.state === state) continue;
                const res = await this.orderService.transitionFulfillmentToState(ctx, f.id, state);
                if (isGraphQlErrorResult(res)) this.logger.warn(`fulfillment → ${state}: ${res.message}`);
            }
        }
    }

    /* =========================================================
       Côté client (Shop API)
       ========================================================= */

    async trackOrder(ctx: RequestContext, code: string, phone: string) {
        const order = await this.connection.getRepository(ctx, Order).findOne({
            where: { code: String(code || '').trim().toUpperCase() },
            relations: ORDER_RELATIONS,
        });
        if (!order || !order.orderPlacedAt) return null;
        const key = phoneKey(phone);
        const addrKey = phoneKey(order.shippingAddress?.phoneNumber || order.customer?.phoneNumber);
        if (!key || key !== addrKey) return null;
        const d = this.toDelivery(order);
        return {
            code: d.code,
            state: d.state,
            placedAt: d.placedAt,
            totalWithTax: d.totalWithTax,
            currencyCode: d.currencyCode,
            restaurantName: d.restaurantName,
            restaurantStatus: d.restaurantStatus,
            deliveryStatus: d.deliveryStatus,
            courierName: d.courierName,
            courierPhone: ['assigned', 'picked_up'].includes(d.deliveryStatus) ? d.courierPhone : null,
            address: d.address,
            lines: d.lines,
            acceptedAt: d.acceptedAt,
            readyAt: d.readyAt,
            pickedUpAt: d.pickedUpAt,
            deliveredAt: d.deliveredAt,
        };
    }

    async phoneAvailable(ctx: RequestContext, phone: string) {
        const key = phoneKey(phone);
        if (key.length < 9) return false;
        const customers = await this.connection.getRepository(ctx, Customer).find({
            where: { phoneNumber: Like(`%${key}`), deletedAt: IsNull() },
            relations: ['user'],
            take: 5,
        });
        return !customers.some(c => c.user && phoneKey(c.phoneNumber) === key);
    }

    /* ========================================================= */

    private async patchOrder(ctx: RequestContext, orderId: ID, patch: Record<string, any>) {
        await this.connection.getRepository(ctx, Order).update({ id: orderId }, { customFields: patch } as any);
    }

    async summaryForWebhook(ctx: RequestContext, orderId: ID) {
        return this.toDelivery(await this.loadOrder(ctx, orderId));
    }
}

function prettify(code: string) {
    return code
        .replace(/[-_]+/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase())
        .trim();
}
