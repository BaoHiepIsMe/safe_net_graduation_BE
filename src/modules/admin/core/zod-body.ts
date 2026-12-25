import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';

/** The OpenAPI body of a route, from the schema that validates it. */
export const ApiZodBody = (schema: z.ZodType) =>
  ApiBody({ schema: jsonSchema(schema) });

export const ApiZodQuery = (schema: z.ZodObject) =>
  applyDecorators(
    ...Object.entries(schema.shape).map(([name, field]) =>
      ApiQuery({
        name,
        required: !(field as z.ZodType).safeParse(undefined).success,
        schema: jsonSchema(field as z.ZodType),
      }),
    ),
  );

export const zod = (schema: z.ZodType) => new ZodValidationPipe(schema);

function jsonSchema(schema: z.ZodType) {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, {
    io: 'input',
    unrepresentable: 'any',
    target: 'openapi-3.0',
  });
  return rest as object;
}

/** A code shown to staff, such as NV-4GTWS4X7. */
export const refSchema = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}-[2-9A-HJKMNP-Z]{6,16}$`));

export const pageQuery = {
  page: z.coerce.number().int().min(1).max(500).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
};

export function paged<T>(
  data: T[],
  total: number,
  query: { page: number; limit: number },
) {
  return {
    data,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}
