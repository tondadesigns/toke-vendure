import {
    AuthenticationStrategy,
    Customer,
    Injector,
    NativeAuthenticationStrategy,
    RequestContext,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { DocumentNode } from 'graphql';
import gql from 'graphql-tag';
import { Like } from 'typeorm';
import { phoneKey } from './constants';

export type PhoneAuthData = { phone: string; password: string };

/**
 * Permet aux clients de se connecter avec leur numéro de téléphone + mot de passe :
 *   mutation { authenticate(input: { phone: { phone: "0812345678", password: "..." } }) { ... } }
 */
export class PhoneAuthenticationStrategy implements AuthenticationStrategy<PhoneAuthData> {
    readonly name = 'phone';
    private connection: TransactionalConnection;
    private native = new NativeAuthenticationStrategy();

    async init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        await this.native.init(injector);
    }

    defineInputType(): DocumentNode {
        return gql`
            input PhoneAuthInput {
                phone: String!
                password: String!
            }
        `;
    }

    async authenticate(ctx: RequestContext, data: PhoneAuthData): Promise<User | false> {
        const key = phoneKey(data.phone);
        if (key.length < 9) return false;

        const customers = await this.connection.getRepository(ctx, Customer).find({
            where: { phoneNumber: Like(`%${key}`) },
            relations: ['user'],
            take: 5,
        });
        const match = customers.find(c => c.user && phoneKey(c.phoneNumber) === key && !c.deletedAt);
        if (!match?.user) return false;

        return this.native.authenticate(ctx, {
            username: match.user.identifier,
            password: data.password,
        });
    }
}
