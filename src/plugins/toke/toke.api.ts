import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, ID, Permission, RequestContext, Transaction, TransactionalConnection } from '@vendure/core';
import gql from 'graphql-tag';
import { courierPermission } from './constants';
import { quoteDelivery } from './kinshasa-shipping.calculator';
import { TokeService } from './toke.service';

const sharedTypes = gql`
    type TokeOrderLine {
        name: String!
        quantity: Int!
        lineTotal: Int!
    }
`;

export const adminApiExtensions = gql`
    ${sharedTypes}

    type TokeDelivery {
        id: ID!
        code: String!
        state: String!
        placedAt: DateTime
        totalWithTax: Int!
        currencyCode: String!
        restaurantName: String!
        restaurantChannel: String!
        restaurantPhone: String
        restaurantAddress: String
        customerName: String!
        customerPhone: String!
        address: String!
        commune: String
        landmark: String
        note: String
        lines: [TokeOrderLine!]!
        restaurantStatus: String!
        deliveryStatus: String!
        courierId: String
        courierName: String
        courierPhone: String
        cashCollected: Int
        acceptedAt: DateTime
        readyAt: DateTime
        pickedUpAt: DateTime
        deliveredAt: DateTime
    }

    type TokeCourier {
        id: ID!
        firstName: String!
        lastName: String!
        phone: String!
        active: Boolean!
        activeDeliveries: Int!
    }

    type TokeCourierCash {
        courierId: ID!
        courierName: String!
        deliveries: Int!
        cashCollected: Int!
        expected: Int!
    }

    type TokeMyDeliveries {
        courierName: String!
        deliveries: [TokeDelivery!]!
    }

    input TokeCreateCourierInput {
        firstName: String!
        lastName: String
        phone: String!
        password: String!
    }

    extend type Query {
        tokeDispatchBoard: [TokeDelivery!]!
        tokeCouriers: [TokeCourier!]!
        tokeCourierCash(from: DateTime!, to: DateTime!): [TokeCourierCash!]!
        tokeMyDeliveries: TokeMyDeliveries!
    }

    extend type Mutation {
        tokeSetRestaurantStatus(orderId: ID!, status: String!, reason: String): TokeDelivery!
        tokeAssignCourier(orderId: ID!, courierId: ID): TokeDelivery!
        tokeCancelOrder(orderId: ID!, reason: String): TokeDelivery!
        tokeCreateCourier(input: TokeCreateCourierInput!): TokeCourier!
        tokeSetCourierActive(id: ID!, active: Boolean!): TokeCourier!
        tokeResetCourierPassword(id: ID!, password: String!): Boolean!
        tokeEnsureSetup: Boolean!
        tokeCourierUpdate(orderId: ID!, status: String!, cashCollected: Int, note: String): TokeDelivery!
    }
`;

export const shopApiExtensions = gql`
    ${sharedTypes}

    type TokeOrderTracking {
        code: String!
        state: String!
        placedAt: DateTime
        totalWithTax: Int!
        currencyCode: String!
        restaurantName: String!
        restaurantStatus: String!
        deliveryStatus: String!
        courierName: String
        courierPhone: String
        address: String!
        lines: [TokeOrderLine!]!
        acceptedAt: DateTime
        readyAt: DateTime
        pickedUpAt: DateTime
        deliveredAt: DateTime
    }

    type TokeDeliveryQuote {
        deliveryFeeUSD: Float!
        serviceFeeUSD: Float!
        clientCommune: String
        restaurantCommune: String
    }

    extend type Query {
        "Estimation des frais de livraison + service pour le restaurant (canal) courant"
        tokeDeliveryQuote(address: String!, commune: String): TokeDeliveryQuote!
        "Suivi d’une commande avec son code et le téléphone utilisé pour la commander"
        tokeTrackOrder(code: String!, phone: String!): TokeOrderTracking
        "Vrai si aucun compte client n’utilise déjà ce numéro"
        tokePhoneAvailable(phone: String!): Boolean!
    }
`;

@Resolver()
export class TokeAdminResolver {
    constructor(private toke: TokeService) {}

    @Query()
    @Allow(Permission.ReadOrder)
    tokeDispatchBoard(@Ctx() ctx: RequestContext) {
        return this.toke.dispatchBoard(ctx);
    }

    @Query()
    @Allow(Permission.ReadOrder)
    tokeCouriers(@Ctx() ctx: RequestContext) {
        return this.toke.listCouriers(ctx);
    }

    @Query()
    @Allow(Permission.ReadOrder)
    tokeCourierCash(@Ctx() ctx: RequestContext, @Args() args: { from: Date; to: Date }) {
        return this.toke.cashSummary(ctx, new Date(args.from), new Date(args.to));
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateOrder)
    tokeSetRestaurantStatus(
        @Ctx() ctx: RequestContext,
        @Args() args: { orderId: ID; status: string; reason?: string },
    ) {
        return this.toke.setRestaurantStatus(ctx, args.orderId, args.status, args.reason);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateOrder)
    tokeAssignCourier(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID; courierId?: ID | null }) {
        return this.toke.assignCourier(ctx, args.orderId, args.courierId ?? null);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateOrder)
    tokeCancelOrder(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID; reason?: string }) {
        return this.toke.cancel(ctx, args.orderId, args.reason);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.CreateAdministrator)
    tokeCreateCourier(
        @Ctx() ctx: RequestContext,
        @Args() args: { input: { firstName: string; lastName: string; phone: string; password: string } },
    ) {
        return this.toke.createCourier(ctx, args.input);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateAdministrator)
    tokeSetCourierActive(@Ctx() ctx: RequestContext, @Args() args: { id: ID; active: boolean }) {
        return this.toke.setCourierActive(ctx, args.id, args.active);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateAdministrator)
    tokeResetCourierPassword(@Ctx() ctx: RequestContext, @Args() args: { id: ID; password: string }) {
        return this.toke.resetCourierPassword(ctx, args.id, args.password);
    }

    @Mutation()
    @Allow(Permission.SuperAdmin)
    async tokeEnsureSetup() {
        await this.toke.ensureSetup();
        return true;
    }

    /* ---- Espace livreur ---- */

    @Query()
    @Allow(courierPermission.Permission)
    tokeMyDeliveries(@Ctx() ctx: RequestContext) {
        return this.toke.myDeliveries(ctx);
    }

    @Transaction()
    @Mutation()
    @Allow(courierPermission.Permission)
    tokeCourierUpdate(
        @Ctx() ctx: RequestContext,
        @Args() args: { orderId: ID; status: 'picked_up' | 'delivered' | 'failed'; cashCollected?: number; note?: string },
    ) {
        return this.toke.courierUpdate(ctx, args.orderId, args.status, args.cashCollected, args.note);
    }
}

@Resolver()
export class TokeShopResolver {
    constructor(
        private toke: TokeService,
        private connection: TransactionalConnection,
    ) {}

    @Query()
    tokeTrackOrder(@Ctx() ctx: RequestContext, @Args() args: { code: string; phone: string }) {
        return this.toke.trackOrder(ctx, args.code, args.phone);
    }

    @Query()
    tokeDeliveryQuote(@Ctx() ctx: RequestContext, @Args() args: { address: string; commune?: string }) {
        return quoteDelivery(ctx, this.connection, { city: args.commune, streetLine1: args.address });
    }

    @Query()
    tokePhoneAvailable(@Ctx() ctx: RequestContext, @Args() args: { phone: string }) {
        return this.toke.phoneAvailable(ctx, args.phone);
    }
}
