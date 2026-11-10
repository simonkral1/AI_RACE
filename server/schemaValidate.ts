/**
 * Minimal JSON-schema checker for the subset used by agent reply schemas:
 * type (object/array/string/boolean/number), properties, required, enum, items, additionalProperties:false.
 * Returns a list of human-readable problems; an empty list means the value conforms.
 */
type Schema = {
  type?: string;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  enum?: readonly unknown[];
  items?: Schema;
  additionalProperties?: boolean;
};

export const validateAgainstSchema = (value: unknown, schema: Schema, path = '$'): string[] => {
  const problems: string[] = [];
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (schema.type && kind !== schema.type) {
    return [`${path}: expected ${schema.type}, got ${kind}`];
  }
  if (schema.enum && !schema.enum.includes(value)) {
    problems.push(`${path}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}`);
  }
  if (schema.type === 'object' && value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (obj[key] === undefined) problems.push(`${path}.${key}: required`);
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (obj[key] !== undefined) problems.push(...validateAgainstSchema(obj[key], sub, `${path}.${key}`));
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!schema.properties || !(key in schema.properties)) problems.push(`${path}.${key}: unexpected property`);
      }
    }
  }
  if (schema.type === 'array' && Array.isArray(value) && schema.items) {
    value.forEach((item, i) => problems.push(...validateAgainstSchema(item, schema.items!, `${path}[${i}]`)));
  }
  return problems;
};
