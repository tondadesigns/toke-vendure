import {
    Channel,
    Injector,
    LanguageCode,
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

/**
 * Frais de livraison par zone de Kinshasa + frais de service.
 * - zone du restaurant : champ « commune » du vendeur (Seller) du canal
 * - zone du client : champ « city » de l’adresse (la commune), sinon détectée dans l’adresse
 */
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
        let restaurantCommune: string | null = null;
        try {
            const channel = await connection.getRepository(ctx, Channel).findOne({
                where: { id: ctx.channelId },
                relations: ['seller'],
            });
            const seller = channel?.seller as (Seller & { customFields?: any }) | undefined;
            restaurantCommune =
                seller?.customFields?.commune || detectCommune(seller?.customFields?.addressLine1) || null;
        } catch {
            restaurantCommune = null;
        }

        const addr = order.shippingAddress || {};
        const clientCommune =
            detectCommune(addr.city) ||
            detectCommune(addr.streetLine1) ||
            detectCommune(addr.streetLine2) ||
            detectCommune(addr.province) ||
            null;

        const delivery = deliveryFeeUSD(zoneOf(restaurantCommune), zoneOf(clientCommune));
        const total = delivery + SERVICE_FEE_USD;

        return {
            price: Math.round(total * 100),
            priceIncludesTax: true,
            taxRate: 0,
            metadata: {
                deliveryFeeUSD: delivery,
                serviceFeeUSD: SERVICE_FEE_USD,
                clientCommune,
                restaurantCommune,
            },
        };
    },
});
