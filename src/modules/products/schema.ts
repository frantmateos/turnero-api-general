import { Type } from '@sinclair/typebox';
import { DataResponse, Money, Nullable } from '../../lib/schemas.js';

export const Product = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  brand: Nullable(Type.String()),
  price: Money,
  stock: Type.Integer(),
  minStock: Type.Integer(),
  trackStock: Type.Boolean(),
  active: Type.Boolean(),
  lowStock: Type.Boolean(),
  // Campos de vitrina pública.
  description: Nullable(Type.String()),
  imageUrl: Nullable(Type.String()),
  showInCatalog: Type.Boolean(),
});

export const ProductListResponse = DataResponse(Type.Array(Product));
export const ProductResponse = DataResponse(Product);

export const CreateProductBody = Type.Object({
  name: Type.String({ minLength: 1 }),
  brand: Type.Optional(Nullable(Type.String())),
  price: Type.Union([Type.Number({ minimum: 0 }), Type.String()]),
  stock: Type.Optional(Type.Integer({ minimum: 0 })),
  minStock: Type.Optional(Type.Integer({ minimum: 0 })),
  trackStock: Type.Optional(Type.Boolean()),
  description: Type.Optional(Nullable(Type.String({ maxLength: 500 }))),
  showInCatalog: Type.Optional(Type.Boolean()),
});

export const UpdateProductBody = Type.Partial(
  Type.Object({
    name: Type.String({ minLength: 1 }),
    brand: Nullable(Type.String()),
    price: Type.Union([Type.Number({ minimum: 0 }), Type.String()]),
    stock: Type.Integer({ minimum: 0 }),
    minStock: Type.Integer({ minimum: 0 }),
    trackStock: Type.Boolean(),
    active: Type.Boolean(),
    description: Nullable(Type.String({ maxLength: 500 })),
    showInCatalog: Type.Boolean(),
  }),
);

export const ProductImageUploadResponse = DataResponse(Type.Object({ url: Type.String() }));
