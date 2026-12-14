import { LanguageCode, PaymentMethodHandler } from '@vendure/core';
import { CASH_ON_DELIVERY_CODE } from './constants';

/**
 * Paiement à la livraison : la commande est acceptée tout de suite
 * (paiement « autorisé »), puis le paiement est « réglé » quand le livreur
 * confirme avoir encaissé l’argent.
 */
export const cashOnDeliveryHandler = new PaymentMethodHandler({
    code: CASH_ON_DELIVERY_CODE,
    description: [
        { languageCode: LanguageCode.fr, value: 'Paiement à la livraison (espèces)' },
        { languageCode: LanguageCode.en, value: 'Cash on delivery' },
    ],
    args: {},
    createPayment: (ctx, order, amount, args, metadata) => {
        return {
            amount,
            state: 'Authorized' as const,
            transactionId: `COD-${order.code}`,
            metadata: {
                public: { method: 'cash-on-delivery' },
                note: typeof metadata?.note === 'string' ? metadata.note.slice(0, 500) : undefined,
            },
        };
    },
    settlePayment: () => ({ success: true }),
    cancelPayment: () => ({ success: true }),
});
