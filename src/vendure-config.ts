import {
    dummyPaymentHandler,
    DefaultJobQueuePlugin,
    DefaultSchedulerPlugin,
    DefaultSearchPlugin,
    VendureConfig,
} from '@vendure/core';
import { defaultEmailHandlers, EmailPlugin, FileBasedTemplateLoader } from '@vendure/email-plugin';
import { AssetServerPlugin } from '@vendure/asset-server-plugin';
import { DashboardPlugin } from '@vendure/dashboard/plugin';
import { GraphiqlPlugin } from '@vendure/graphiql-plugin';
import 'dotenv/config';
import path from 'path';
import { TokePlugin } from './plugins/toke/toke.plugin';

const IS_DEV = process.env.APP_ENV === 'dev';
const serverPort = +process.env.PORT || 3000;
// Adresse de l'app Toke (pour les liens dans les e-mails, ex. « mot de passe oublié »)
const STOREFRONT_URL = (process.env.STOREFRONT_URL || 'https://toke-black.vercel.app').replace(/\/$/, '');

export const config: VendureConfig = {
    apiOptions: {
        port: serverPort,
        adminApiPath: 'admin-api',
        shopApiPath: 'shop-api',
        trustProxy: IS_DEV ? false : 1,
        // The following options are useful in development mode,
        // but are best turned off for production for security
        // reasons.
        ...(IS_DEV ? {
            adminApiDebug: true,
            shopApiDebug: true,
        } : {}),
    },
    authOptions: {
        tokenMethod: ['bearer', 'cookie'],
        superadminCredentials: {
            identifier: process.env.SUPERADMIN_USERNAME,
            password: process.env.SUPERADMIN_PASSWORD,
        },
        cookieOptions: {
          secret: process.env.COOKIE_SECRET,
        },
    },
    dbConnectionOptions: {
        type: 'better-sqlite3',
        // See the README.md "Migrations" section for an explanation of
        // the `synchronize` and `migrations` options.
        synchronize: true,
        migrations: [path.join(__dirname, './migrations/*.+(js|ts)')],
        logging: false,
        database: process.env.DATABASE_PATH || path.join(__dirname, '../vendure.sqlite'),
    },
    paymentOptions: {
        paymentMethodHandlers: [dummyPaymentHandler],
    },
    // When adding or altering custom field definitions, the database will
    // need to be updated. See the "Migrations" section in README.md.
    customFields: {
    // Les champs « livreur », « note client », etc. sont ajoutés par TokePlugin.
    Order: [
    // « readonly » : visibles par le client, mais modifiables seulement par le serveur
    // (sinon n'importe quel client pourrait marquer sa commande « livrée »).
    { name: 'restaurantStatus', type: 'string', defaultValue: 'received', public: true, readonly: true },
    { name: 'prepMinutes', type: 'int', defaultValue: 20, public: true, readonly: true },

    // Tookan integration
    { name: 'tookanTaskId', type: 'string', nullable: true, public: true, readonly: true },
    { name: 'deliveryStatus', type: 'string', defaultValue: 'not_started', public: true, readonly: true },
    { name: 'trackingUrl', type: 'string', nullable: true, public: true, readonly: true },

    // Timestamps (optionnel mais très utile)
    { name: 'acceptedAt', type: 'datetime', nullable: true, public: true, readonly: true },
    { name: 'readyAt', type: 'datetime', nullable: true, public: true, readonly: true },
    { name: 'deliveredAt', type: 'datetime', nullable: true, public: true, readonly: true },
  ],

  // Pour stocker infos resto utiles (adresse pickup, tel, commission)
  Seller: [
    { name: 'phone', type: 'string', nullable: true },
    { name: 'addressLine1', type: 'string', nullable: true },
    { name: 'commune', type: 'string', nullable: true },
    { name: 'commissionPercent', type: 'int', defaultValue: 10 }, // ex 10%
  ],
    },
    plugins: [
        TokePlugin,
        GraphiqlPlugin.init(),
        AssetServerPlugin.init({
            route: 'assets',
            assetUploadDir: path.join(__dirname, '../static/assets'),
            // For local dev, the correct value for assetUrlPrefix should
            // be guessed correctly, but for production it will usually need
            // to be set manually to match your production url.
            assetUrlPrefix: IS_DEV ? undefined : 'https://www.my-shop.com/assets/',
        }),
        DefaultSchedulerPlugin.init(),
        DefaultJobQueuePlugin.init({ useDatabaseForBuffer: true }),
        DefaultSearchPlugin.init({ bufferUpdates: false, indexStockStatus: true }),
        EmailPlugin.init({
            devMode: true,
            outputPath: path.join(__dirname, '../static/email/test-emails'),
            route: 'mailbox',
            handlers: defaultEmailHandlers,
            templateLoader: new FileBasedTemplateLoader(path.join(__dirname, '../static/email/templates')),
            globalTemplateVars: {
                // The following variables will change depending on your storefront implementation.
                // Here we are assuming a storefront running at http://localhost:8080.
                fromAddress: process.env.EMAIL_FROM || '"Toke" <noreply@toke.app>',
                verifyEmailAddressUrl: `${STOREFRONT_URL}/verify`,
                passwordResetUrl: `${STOREFRONT_URL}/password-reset`,
                changeEmailAddressUrl: `${STOREFRONT_URL}/verify-email-address-change`
            },
        }),
        DashboardPlugin.init({
            route: 'dashboard',
            appDir: IS_DEV
                ? path.join(__dirname, '../dist/dashboard')
                : path.join(__dirname, 'dashboard'),
        }),
    ],
};

