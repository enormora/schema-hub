import type { FieldShape } from './query-schema.ts';
import { type BuildContext, collectSchemaReferences } from './serializer.ts';
import type { FieldOptionsRegistry } from './type-name.ts';

export function createBuildContext(
    registry: FieldOptionsRegistry,
    rootShape: FieldShape
): BuildContext {
    return {
        counts: collectSchemaReferences(registry, rootShape),
        nameForSchema: new Map(),
        counterPerTypeName: new Map(),
        definitions: new Map()
    };
}
