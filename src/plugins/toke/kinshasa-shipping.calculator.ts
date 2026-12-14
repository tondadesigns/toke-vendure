import {
    Channel,
    Injector,
    LanguageCode,
    RequestContext,
    Seller,
    ShippingCalculator,
    TransactionalConnection,
} from '@vendure/core';
import {
    KINSHASA_SHIPPING_CODE,
    SERVICE_FEE_USD,
    deliveryFeeUSD,
    detectCommune,
    zoneOf,
} from './constants';

let connection: TransactionalConnection;

export type DeliveryQuote = {
    deliveryFeeUSD: number;
    serviceFeeUSD: number;
    clientCommune: string | null;
    restaurantCommune: string | null;
};

/**
 * Frais pour le canal (restaurant) courant et une adresse client.
 * Utilisé par le mode de livraison ET par l'estimation affichée dans l'app (mêmes règles).
 * - zone du restaurant : champ « commune » du vendeur (Seller) du canal
 * - zone du client : champ « city » de l’adresse (la commune), sinon détectée dans l’adresse
 */
export async function quoteDelivery(
    ctx: RequestContext,
    conn: TransactionalConnection,
    addr: { city?: string | null; streetLine1?: string | null; streetLine2?: string | null; province?: string | null },
): Promise<DeliveryQuote> {
    let restaurantCommune: string | null = null;
    try {
        const channel = await conn.getRepository(ctx, Channel).findOne({
            where: { id: ctx.channelId },
            relations: ['seller'],
        });
        const seller = channel?.seller as (Seller & { customFields?: any }) | undefined;
        restaurantCommune =
            seller?.customFields?.commune || detectCommune(seller?.customFields?.addressLine1) || null;
    } catch {
        restaurantCommune = null;
    }
    const clientCommune =
        detectCommune(addr.city) ||
        detectCommune(addr.streetLine1) ||
        detectCommune(addr.streetLine2) ||
        detectCommune(addr.province) ||
        null;
    return {
        deliveryFeeUSD: deliveryFeeUSD(zoneOf(restaurantCommune), zoneOf(clientCommune)),
        serviceFeeUSD: SERVICE_FEE_USD,
        clientCommune,
        restaurantCommune,
    };
}

/** Frais de livraison par zone de Kinshasa + frais de service. */
export const kinshasaShippingCalculator = new ShippingCalculator({
    code: KINSHASA_SHIPPING_CODE,
    description: [
        { languageCode: LanguageCode.fr, value: 'Livraison Kinshasa par zones (+ frais de service)' },
        { languageCode: LanguageCode.en, value: 'Kinshasa zone delivery (+ service fee)' },
    ],
    args: {},
    init(injector: Injector) {
        connection = injector.get(TransactionalConnection);
    },
    calculate: async (ctx, order) => {
        const q = await quoteDelivery(ctx, connection, order.shippingAddress || {});
        return {
            price: Math.round((q.deliveryFeeUSD + q.serviceFeeUSD) * 100),
            priceIncludesTax: true,
            taxRate: 0,
            metadata: q,
        };
    },
});
