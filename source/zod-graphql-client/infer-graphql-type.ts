/* eslint-disable no-underscore-dangle -- we need to access _zod */
/* eslint-disable functional/prefer-immutable-types -- parameters are third-party zod schema types that are only read */
import {
    $ZodArray,
    $ZodBoolean,
    type $ZodCheckDef,
    type $ZodCheckNumberFormatDef,
    $ZodNullable,
    $ZodNumber,
    $ZodOptional,
    $ZodString,
    type $ZodType,
    type $ZodTypeDef
} from 'zod/v4/core';

export class GraphqlTypeInferenceError extends Error {
    public constructor(message: string, options?: ErrorOptions) {
        super(message, options);

        this.name = 'GraphqlTypeInferenceError';
    }
}

const integerNumberFormats = new Set([ 'safeint', 'int32', 'int64', 'uint32', 'uint64' ]);

type NumberFormatDefinition = Readonly<
    Partial<Pick<$ZodCheckNumberFormatDef, 'format'>> & ($ZodCheckDef | $ZodTypeDef)
>;

function hasIntegerFormatDefinition(definition: NumberFormatDefinition): boolean {
    return definition.format !== undefined && integerNumberFormats.has(definition.format);
}

function hasIntegerFormat(schema: $ZodNumber): boolean {
    const { def } = schema._zod;
    if (hasIntegerFormatDefinition(def)) {
        return true;
    }

    const { checks = [] } = def;
    return checks.some(function (check) {
        return hasIntegerFormatDefinition(check._zod.def);
    });
}

type UnwrappedNullable = { readonly innerSchema: $ZodType; readonly isNullable: boolean; };

function unwrapNullable(schema: $ZodType): UnwrappedNullable {
    let current: $ZodType = schema;
    let isNullable = false;
    while (current instanceof $ZodNullable || current instanceof $ZodOptional) {
        current = current._zod.def.innerType;
        isNullable = true;
    }
    return { innerSchema: current, isNullable };
}

export function inferGraphqlType(schema: $ZodType): string {
    const { innerSchema, isNullable } = unwrapNullable(schema);

    const nonNullType = inferNonNullType(innerSchema);
    return isNullable ? nonNullType : `${nonNullType}!`;
}

function inferPrimitiveType(schema: $ZodType): string | null {
    if (schema instanceof $ZodString) {
        return 'String';
    }
    if (schema instanceof $ZodBoolean) {
        return 'Boolean';
    }
    if (schema instanceof $ZodNumber) {
        return hasIntegerFormat(schema) ? 'Int' : 'Float';
    }
    return null;
}

function buildInferenceErrorMessage(kind: string): string {
    return [
        `Cannot infer a GraphQL type for Zod schema of kind "${kind}".`,
        'Use variable(type, schema) to declare the GraphQL type explicitly.'
    ]
        .join(' ');
}

function inferNonNullType(schema: $ZodType): string {
    if (schema instanceof $ZodArray) {
        return `[${inferGraphqlType(schema._zod.def.element)}]`;
    }
    const primitiveType = inferPrimitiveType(schema);
    if (primitiveType !== null) {
        return primitiveType;
    }
    throw new GraphqlTypeInferenceError(buildInferenceErrorMessage(schema._zod.def.type));
}
