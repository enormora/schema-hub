/* eslint-disable no-underscore-dangle -- we need to access _zod */
import {
    $ZodUndefined
} from 'zod/v4/core';
import { isCustomScalarSchema } from './custom-scalar.ts';
import type { FragmentDefinition } from './fragment-definitions.ts';
import {
    type FieldArray,
    type FieldSchema,
    type FieldSchemaTuple,
    type FieldShape,
    type FragmentsSchema,
    type FragmentUnionOptionSchema,
    isFieldArraySchema,
    isFragmentsSchema,
    isObjectOrListSchema,
    isStrictObjectSchema,
    isUnionOrListSchema,
    type NonWrappedFieldSchema,
    type ObjectOrListSchema,
    type StrictObjectSchema,
    type UnionOrListSchema,
    unwrapFieldSchema,
    unwrapFieldSchemaChain
} from './query-schema.ts';
import {
    type FieldOptionsRegistry,
    type GraphqlFieldOptions,
    resolveTypeName
} from './type-name.ts';
import { normalizeParameterList } from './values/parameter-list.ts';
import type { NormalizedGraphqlValue } from './values/value.ts';
import { mergeVariables } from './values/variable-set.ts';

// StrictObjectSchema<FieldShape> as a Map key triggers TS2589 (excessively deep). The shape
// of the schema is irrelevant for identity-based lookups, so we widen to FieldSchema here.
/* eslint-disable functional/type-declaration-immutability, enormora-typescript/prefer-readonly-types -- mutable accumulator threaded through the recursive serializer */
export type BuildContext = {
    counts: ReadonlyMap<FieldSchema, number>;
    nameForSchema: Map<FieldSchema, string>;
    counterPerTypeName: Map<string, number>;
    definitions: Map<string, FragmentDefinition>;
};
/* eslint-enable functional/type-declaration-immutability, enormora-typescript/prefer-readonly-types -- end of the mutable accumulator type */

export type SerializedRootShape = {
    readonly bodyEntries: readonly string[];
    readonly referencedVariables: ReadonlySet<string>;
};

type FragmentAllocation = {
    readonly fragmentName: string;
    readonly typeName: string;
};

type DiscriminatorValue = boolean | number | string;

const minimumReuseCountForFragment = 2;

const cyclicSchemaErrorMessage = 'Cyclic schema detected without a resolvable GraphQL type name. ' +
    "Register it with graphqlFieldOptions(schema, { typeName: '...' }) " +
    "or add `__typename: z.literal('...')` to its shape so the builder can emit a named fragment.";

function unwrapFromArraySchema<SchemaType extends NonWrappedFieldSchema>(
    predicate: (schema: NonWrappedFieldSchema) => schema is SchemaType,
    schema: FieldArray
): SchemaType | null {
    const elementSchema = unwrapFieldSchema(schema._zod.def.element);
    if (predicate(elementSchema)) {
        return elementSchema;
    }
    return null;
}

function unwrapFromTupleSchema<SchemaType extends NonWrappedFieldSchema>(
    predicate: (schema: NonWrappedFieldSchema) => schema is SchemaType,
    schema: FieldSchemaTuple
): SchemaType | null {
    const { items } = schema._zod.def;
    const [ firstElementSchema ] = items;
    const unwrappedElementSchema = unwrapFieldSchema(firstElementSchema);
    if (predicate(unwrappedElementSchema)) {
        return unwrappedElementSchema;
    }
    return null;
}

function getObjectSchema(schema: ObjectOrListSchema): StrictObjectSchema<FieldShape> | null {
    if (isStrictObjectSchema(schema)) {
        return schema;
    }
    if (isFieldArraySchema(schema)) {
        return unwrapFromArraySchema(isStrictObjectSchema, schema);
    }
    return unwrapFromTupleSchema(isStrictObjectSchema, schema);
}

function getUnionSchema(schema: UnionOrListSchema): FragmentsSchema | null {
    if (isFragmentsSchema(schema)) {
        return schema;
    }
    if (isFieldArraySchema(schema)) {
        return unwrapFromArraySchema(isFragmentsSchema, schema);
    }
    return unwrapFromTupleSchema(isFragmentsSchema, schema);
}

function getFieldOptionsForSchema(
    registry: FieldOptionsRegistry,
    schema: FieldSchema
): GraphqlFieldOptions {
    const unwrappingResult = unwrapFieldSchemaChain(schema);
    const queue: FieldSchema[] = [ ...unwrappingResult.wrapperElements, unwrappingResult.unwrappedSchema ];
    for (const currentSchema of queue) {
        const fieldOptions = registry.get(currentSchema);
        if (fieldOptions !== undefined) {
            return fieldOptions;
        }
    }
    return {};
}

function serializedFieldSelector(
    registry: FieldOptionsRegistry,
    fieldName: string,
    fieldSchema: FieldSchema
): NormalizedGraphqlValue {
    const { aliasFor, parameters } = getFieldOptionsForSchema(registry, fieldSchema);
    const selectorName = aliasFor === undefined ? fieldName : `${fieldName}: ${aliasFor}`;
    if (parameters === undefined) {
        return { serializedValue: selectorName, referencedVariables: new Set() };
    }
    const normalizedParameterList = normalizeParameterList(parameters);
    return {
        serializedValue: `${selectorName}${normalizedParameterList.serializedValue}`,
        referencedVariables: normalizedParameterList.referencedVariables
    };
}

function combineFieldSelectorAndFieldBody(
    fieldSelector: NormalizedGraphqlValue,
    fieldBody: NormalizedGraphqlValue
): NormalizedGraphqlValue {
    return {
        serializedValue: `${fieldSelector.serializedValue}${fieldBody.serializedValue}`,
        referencedVariables: mergeVariables(fieldSelector.referencedVariables, fieldBody.referencedVariables)
    };
}

function getObjectSchemasFromList(
    unwrapped: NonWrappedFieldSchema
): readonly StrictObjectSchema<FieldShape>[] {
    if (!isObjectOrListSchema(unwrapped)) {
        return [];
    }
    const objectSchema = getObjectSchema(unwrapped);
    return objectSchema === null ? [] : [ objectSchema ];
}

function getOptionsFromUnion(
    unwrapped: NonWrappedFieldSchema
): readonly FragmentUnionOptionSchema[] {
    if (!isUnionOrListSchema(unwrapped)) {
        return [];
    }
    const unionSchema = getUnionSchema(unwrapped);
    return unionSchema === null ? [] : unionSchema._zod.def.options;
}

function getSchemasToVisit(
    unwrapped: NonWrappedFieldSchema
): readonly StrictObjectSchema<FieldShape>[] {
    if (unwrapped instanceof $ZodUndefined) {
        return [];
    }
    const objectSchemas = getObjectSchemasFromList(unwrapped);
    if (objectSchemas.length > 0) {
        return objectSchemas;
    }
    return getOptionsFromUnion(unwrapped);
}

function ensureCycleHasResolvableTypeName(
    registry: FieldOptionsRegistry,
    objectSchema: StrictObjectSchema<FieldShape>
): void {
    if (resolveTypeName(registry, objectSchema) !== null) {
        return;
    }
    throw new Error(cyclicSchemaErrorMessage);
}

export function collectSchemaReferences(
    registry: FieldOptionsRegistry,
    rootShape: FieldShape
): Map<FieldSchema, number> {
    const counts = new Map<FieldSchema, number>();
    const visiting = new Set<FieldSchema>();

    function visitObject(objectSchema: StrictObjectSchema<FieldShape>): void {
        counts.set(objectSchema, (counts.get(objectSchema) ?? 0) + 1);
        if (visiting.has(objectSchema)) {
            ensureCycleHasResolvableTypeName(registry, objectSchema);
            return;
        }
        visiting.add(objectSchema);
        for (const childSchema of Object.values(objectSchema._zod.def.shape)) {
            visitField(childSchema);
        }
        visiting.delete(objectSchema);
    }

    function visitField(fieldSchema: FieldSchema): void {
        if (isCustomScalarSchema(fieldSchema)) {
            return;
        }
        const unwrapped = unwrapFieldSchema(fieldSchema);
        for (const objectSchema of getSchemasToVisit(unwrapped)) {
            visitObject(objectSchema);
        }
    }

    for (const fieldSchema of Object.values(rootShape)) {
        visitField(fieldSchema);
    }

    return counts;
}

// eslint-disable-next-line functional/prefer-immutable-types -- mutates the shared fragment-name counter in place
function allocateFragmentName(typeName: string, counterPerTypeName: Map<string, number>): string {
    const nextIndex = (counterPerTypeName.get(typeName) ?? 0) + 1;
    counterPerTypeName.set(typeName, nextIndex);
    return `${typeName}_${nextIndex}`;
}

function tryAllocateFragmentForSchema(
    registry: FieldOptionsRegistry,
    objectSchema: StrictObjectSchema<FieldShape>,
    context: BuildContext
): FragmentAllocation | null {
    const count = context.counts.get(objectSchema) ?? 0;
    if (count < minimumReuseCountForFragment) {
        return null;
    }
    const typeName = resolveTypeName(registry, objectSchema);
    if (typeName === null) {
        return null;
    }
    const fragmentName = allocateFragmentName(typeName, context.counterPerTypeName);
    context.nameForSchema.set(objectSchema, fragmentName);
    return { fragmentName, typeName };
}

function storeFragmentDefinition(
    registry: FieldOptionsRegistry,
    allocation: FragmentAllocation,
    objectSchema: StrictObjectSchema<FieldShape>,
    context: BuildContext
): void {
    const body = serializeObjectSchemaInline(registry, objectSchema, context);
    context.definitions.set(allocation.fragmentName, {
        typeName: allocation.typeName,
        body: body.serializedValue,
        referencedVariables: body.referencedVariables
    });
}

function maybeAssignFragmentName(
    registry: FieldOptionsRegistry,
    objectSchema: StrictObjectSchema<FieldShape>,
    context: BuildContext
): string | null {
    const existing = context.nameForSchema.get(objectSchema);
    if (existing !== undefined) {
        return existing;
    }
    const allocation = tryAllocateFragmentForSchema(registry, objectSchema, context);
    if (allocation === null) {
        return null;
    }
    storeFragmentDefinition(registry, allocation, objectSchema, context);
    return allocation.fragmentName;
}

function serializeObjectSchemaInline(
    registry: FieldOptionsRegistry,
    objectSchema: FragmentUnionOptionSchema | StrictObjectSchema<FieldShape>,
    context: BuildContext
): NormalizedGraphqlValue {
    const entries = Object
        .entries(objectSchema._zod.def.shape)
        .toSorted(function ([ nameA ], [ nameB ]) {
            return nameA.localeCompare(nameB);
        });
    let referencedVariables = new Set<string>();
    const serializedEntries: string[] = [];
    for (const [ fieldName, fieldSchema ] of entries) {
        const serializedField = serializeFieldSchema(registry, fieldName, fieldSchema, context);
        referencedVariables = mergeVariables(referencedVariables, serializedField.referencedVariables);
        serializedEntries.push(serializedField.serializedValue);
    }
    return {
        serializedValue: ` { ${serializedEntries.join(', ')} }`,
        referencedVariables
    };
}

function serializeFragmentReference(
    assignedName: string,
    context: BuildContext
): NormalizedGraphqlValue {
    const definition = context.definitions.get(assignedName);
    return {
        serializedValue: `...${assignedName}`,
        referencedVariables: definition?.referencedVariables ?? new Set()
    };
}

function wrapFragmentReferenceAsBody(
    assignedName: string,
    context: BuildContext
): NormalizedGraphqlValue {
    const reference = serializeFragmentReference(assignedName, context);
    return {
        serializedValue: ` { ${reference.serializedValue} }`,
        referencedVariables: reference.referencedVariables
    };
}

function lookupDiscriminatorName(
    discriminatorName: unknown,
    index: number
): DiscriminatorValue {
    if (discriminatorName === undefined || discriminatorName === null) {
        throw new Error(`Fragment name for index ${index} is undefined`);
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- discriminator values come from zod's untyped PropValues but are always primitives
    return discriminatorName as DiscriminatorValue;
}

function serializeInlineUnionOption(
    registry: FieldOptionsRegistry,
    discriminatorName: DiscriminatorValue,
    fragmentSchema: FragmentUnionOptionSchema,
    context: BuildContext
): NormalizedGraphqlValue {
    const serializedFragment = serializeObjectSchemaInline(registry, fragmentSchema, context);
    return {
        serializedValue: `... on ${discriminatorName.toString()}${serializedFragment.serializedValue}`,
        referencedVariables: serializedFragment.referencedVariables
    };
}

function serializeFragmentUnionOption(
    registry: FieldOptionsRegistry,
    discriminatorName: DiscriminatorValue,
    fragmentSchema: FragmentUnionOptionSchema,
    context: BuildContext
): NormalizedGraphqlValue {
    const assignedName = maybeAssignFragmentName(registry, fragmentSchema, context);
    if (assignedName !== null) {
        return serializeFragmentReference(assignedName, context);
    }
    return serializeInlineUnionOption(registry, discriminatorName, fragmentSchema, context);
}

function serializeFragments(
    registry: FieldOptionsRegistry,
    unionSchema: FragmentsSchema,
    context: BuildContext
): NormalizedGraphqlValue {
    let referencedVariables = new Set<string>();
    const serializedFragments: string[] = [];
    const pairedOptions = unionSchema._zod.def.options.flatMap(function (fragmentSchema) {
        const discriminatorNames = Array.from(fragmentSchema._zod.propValues?.__typename ?? []);
        return discriminatorNames.map(function (discriminatorName, index) {
            return {
                discriminatorName: lookupDiscriminatorName(discriminatorName, index),
                fragmentSchema
            };
        });
    });
    const sortedOptions = pairedOptions.toSorted(function (optionA, optionB) {
        return optionA.discriminatorName.toString().localeCompare(optionB.discriminatorName.toString());
    });
    for (const { discriminatorName, fragmentSchema } of sortedOptions) {
        const optionResult = serializeFragmentUnionOption(registry, discriminatorName, fragmentSchema, context);
        referencedVariables = mergeVariables(referencedVariables, optionResult.referencedVariables);
        serializedFragments.push(optionResult.serializedValue);
    }
    return {
        serializedValue: ` { ${serializedFragments.join(', ')} }`,
        referencedVariables
    };
}

function serializeObjectField(
    registry: FieldOptionsRegistry,
    fieldSelector: NormalizedGraphqlValue,
    objectSchema: StrictObjectSchema<FieldShape>,
    context: BuildContext
): NormalizedGraphqlValue {
    const assignedName = maybeAssignFragmentName(registry, objectSchema, context);
    if (assignedName !== null) {
        return combineFieldSelectorAndFieldBody(
            fieldSelector,
            wrapFragmentReferenceAsBody(assignedName, context)
        );
    }
    return combineFieldSelectorAndFieldBody(
        fieldSelector,
        serializeObjectSchemaInline(registry, objectSchema, context)
    );
}

function serializeUnionField(
    registry: FieldOptionsRegistry,
    fieldSelector: NormalizedGraphqlValue,
    unionSchema: FragmentsSchema,
    context: BuildContext
): NormalizedGraphqlValue {
    return combineFieldSelectorAndFieldBody(
        fieldSelector,
        serializeFragments(registry, unionSchema, context)
    );
}

function trySerializeObjectField(
    registry: FieldOptionsRegistry,
    fieldSelector: NormalizedGraphqlValue,
    unwrapped: NonWrappedFieldSchema,
    context: BuildContext
): NormalizedGraphqlValue | null {
    if (!isObjectOrListSchema(unwrapped)) {
        return null;
    }
    const objectSchema = getObjectSchema(unwrapped);
    if (objectSchema === null) {
        return null;
    }
    return serializeObjectField(registry, fieldSelector, objectSchema, context);
}

function trySerializeUnionField(
    registry: FieldOptionsRegistry,
    fieldSelector: NormalizedGraphqlValue,
    unwrapped: NonWrappedFieldSchema,
    context: BuildContext
): NormalizedGraphqlValue | null {
    if (!isUnionOrListSchema(unwrapped)) {
        return null;
    }
    const unionSchema = getUnionSchema(unwrapped);
    if (unionSchema === null) {
        return null;
    }
    return serializeUnionField(registry, fieldSelector, unionSchema, context);
}

function serializeUnwrappedFieldBody(
    registry: FieldOptionsRegistry,
    fieldSelector: NormalizedGraphqlValue,
    unwrapped: NonWrappedFieldSchema,
    context: BuildContext
): NormalizedGraphqlValue | null {
    if (unwrapped instanceof $ZodUndefined) {
        return { serializedValue: '', referencedVariables: new Set() };
    }
    return trySerializeObjectField(registry, fieldSelector, unwrapped, context) ??
        trySerializeUnionField(registry, fieldSelector, unwrapped, context);
}

function serializeFieldSchema(
    registry: FieldOptionsRegistry,
    fieldName: string,
    fieldSchema: FieldSchema,
    context: BuildContext
): NormalizedGraphqlValue {
    const fieldSelector = serializedFieldSelector(registry, fieldName, fieldSchema);
    if (isCustomScalarSchema(fieldSchema)) {
        return fieldSelector;
    }
    const unwrapped = unwrapFieldSchema(fieldSchema);
    return serializeUnwrappedFieldBody(registry, fieldSelector, unwrapped, context) ?? fieldSelector;
}

export function serializeRootShape(
    registry: FieldOptionsRegistry,
    rootShape: FieldShape,
    context: BuildContext
): SerializedRootShape {
    let referencedVariables = new Set<string>();
    const bodyEntries: string[] = [];
    const sortedEntries = Object.entries(rootShape).toSorted(function ([ nameA ], [ nameB ]) {
        return nameA.localeCompare(nameB);
    });
    for (const [ fieldName, fieldSchema ] of sortedEntries) {
        const serializedField = serializeFieldSchema(registry, fieldName, fieldSchema, context);
        if (serializedField.serializedValue.length > 0) {
            bodyEntries.push(serializedField.serializedValue);
        }
        referencedVariables = mergeVariables(referencedVariables, serializedField.referencedVariables);
    }
    return { bodyEntries, referencedVariables };
}
