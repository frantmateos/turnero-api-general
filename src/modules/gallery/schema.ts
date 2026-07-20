import { Type } from '@sinclair/typebox';
import { DataResponse, Nullable } from '../../lib/schemas.js';

// Imagen de la galería pública. La creación ES la subida (image_url obligatorio);
// el caption se edita aparte.
export const GalleryImage = Type.Object({
  id: Type.String({ format: 'uuid' }),
  imageUrl: Type.String(),
  caption: Nullable(Type.String()),
  sortOrder: Type.Integer(),
});

export const GalleryListResponse = DataResponse(Type.Array(GalleryImage));
export const GalleryResponse = DataResponse(GalleryImage);

export const UpdateGalleryBody = Type.Object({
  caption: Nullable(Type.String({ maxLength: 200 })),
});

export const ReorderBody = Type.Object({ ids: Type.Array(Type.String({ format: 'uuid' })) });
