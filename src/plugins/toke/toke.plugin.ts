import { OnApplicationBootstrap } from '@nestjs/common';
import {
    ChannelEvent,
    EventBus,
    LanguageCode,
    Logger,
    OrderPlacedEvent,
    PluginCommonModule,
    VendurePlugin,
} from '@vendure/core';
import { cashOnDeliveryHandler } from './cash-on-delivery.handler';
import { courierPermission } from './constants';
import { kinshasaShippingCalculator } from './kinshasa-shipping.calculator';
import { PhoneAuthenticationStrategy } from './phone-auth.strategy';
import { TokeAdminResolver, TokeShopResolver, adminApiExtensions, shopApiExtensions } from './toke.api';
import { TokeService } from './toke.service';

const fr = (value: string) => [{ languageCode: LanguageCode.fr, value }];

/**
 * Plugin Toke :
 * - paiement à la livraison
 * - frais de livraison par zones de Kinshasa
 * - connexion client par téléphone
 * - livreurs (comptes, attribution, statuts, encaissement)
 * - suivi de commande côté client
 * - webhook optionnel « nouvelle commande » (TOKE_NEW_ORDER_WEBHOOK_URL)
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    providers: [TokeService],
    adminApiExtensions: { schema: adminApiExtensions, resolvers: [TokeAdminResolver] },
    shopApiExtensions: { schema: shopApiExtensions, resolvers: [TokeShopResolver] },
    compatibility: '^3.0.0',
    configuration: config => {
        config.paymentOptions.paymentMethodHandlers.push(cashOnDeliveryHandler);
        config.shippingOptions.shippingCalculators.push(kinshasaShippingCalculator);
        config.authOptions.customPermissions.push(courierPermission);
        config.authOptions.shopAuthenticationStrategy.push(new PhoneAuthenticationStrategy());
        // Pas d’e-mail de vérification : les clients peuvent commander tout de suite après l’inscription.
        config.authOptions.requireVerification = false;

        config.customFields.Order.push(
            { name: 'customerNote', type: 'string', length: 1000, nullable: true, public: true, label: fr('Note du client') },
            { name: 'courierId', type: 'string', nullable: true, public: false, readonly: true, label: fr('ID livreur') },
            { name: 'courierName', type: 'string', nullable: true, public: true, readonly: true, label: fr('Livreur') },
            { name: 'courierPhone', type: 'string', nullable: true, public: true, readonly: true, label: fr('Téléphone livreur') },
            { name: 'cashCollected', type: 'int', nullable: true, public: false, readonly: true, label: fr('Montant encaissé (centimes)') },
            { name: 'courierNote', type: 'string', length: 1000, nullable: true, public: false, readonly: true, label: fr('Note du livreur') },
            { name: 'pickedUpAt', type: 'datetime', nullable: true, public: true, readonly: true, label: fr('Récupérée à') },
        );
        config.customFields.Administrator.push(
            { name: 'isCourier', type: 'boolean', defaultValue: false, label: fr('Est livreur') },
            { name: 'courierActive', type: 'boolean', defaultValue: true, label: fr('Livreur actif') },
            { name: 'courierPhone', type: 'string', nullable: true, label: fr('Téléphone livreur') },
        );
        return config;
    },
})
export class TokePlugin implements OnApplicationBootstrap {
    constructor(
        private toke: TokeService,
        private eventBus: EventBus,
    ) {}

    async onApplicationBootstrap() {
        try {
            await this.toke.ensureSetup();
        } catch (e: any) {
            Logger.error(`Mise en place Toke impossible : ${e?.message || e}`, 'TokePlugin');
        }

        // Nouveau restaurant (canal) → lui donner le paiement à la livraison et la livraison Toke.
        this.eventBus.ofType(ChannelEvent).subscribe(event => {
            if (event.type === 'created') {
                this.toke.ensureSetup().catch(err => Logger.error(String(err), 'TokePlugin'));
            }
        });

        // Nouvelle commande → webhook (WhatsApp via Make/Zapier/n8n, Telegram, etc.)
        const url = process.env.TOKE_NEW_ORDER_WEBHOOK_URL;
        if (url) {
            this.eventBus.ofType(OrderPlacedEvent).subscribe(async event => {
                try {
                    const d = await this.toke.summaryForWebhook(event.ctx, event.order.id);
                    const total = (d.totalWithTax / 100).toFixed(2);
                    const text =
                        `🛵 Nouvelle commande ${d.code} — ${d.restaurantName}\n` +
                        d.lines.map(l => `• ${l.quantity} × ${l.name}`).join('\n') +
                        `\nTotal à encaisser : ${total} ${d.currencyCode}` +
                        `\nClient : ${d.customerName} ${d.customerPhone}` +
                        `\nAdresse : ${d.address}${d.landmark ? ` (${d.landmark})` : ''}`;
                    await fetch(url, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ event: 'order.placed', text, order: d }),
                    });
                } catch (e: any) {
                    Logger.warn(`Webhook nouvelle commande : ${e?.message || e}`, 'TokePlugin');
                }
            });
        }
    }
}
