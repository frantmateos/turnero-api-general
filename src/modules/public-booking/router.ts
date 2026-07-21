import type { FastifyInstance } from 'fastify';
import { Type } from '@sinclair/typebox';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  AvailabilityQuery,
  AvailabilityResponse,
  ClinicResponse,
  CreateBookingBody,
  CreateBookingResponse,
  EmployeesQuery,
  EmployeesResponse,
  ErrorResponse,
  ManageParam,
  ManageResponse,
  PublicGalleryResponse,
  PublicProductsResponse,
  PublicTeamResponse,
  PublicTestimonialsResponse,
  RescheduleBody,
  SlugParam,
} from './schema.js';
import * as service from './service.js';

// Límites de rate por-ruta para la superficie pública (se ignoran en test, donde
// el plugin de rate-limit no se registra).
const rl = (max: number, timeWindow = '1 minute') => ({ rateLimit: { max, timeWindow } });

export async function publicBookingRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/public/:slug/clinic',
    { config: rl(60), schema: { params: SlugParam, response: { 200: ClinicResponse, 404: ErrorResponse } } },
    async (req) => {
      const { tenant, db, cfg } = await service.loadContext(req.params.slug);
      return { data: await service.getClinic(tenant.id, db, cfg) };
    },
  );

  r.get(
    '/public/:slug/products',
    { config: rl(60), schema: { params: SlugParam, response: { 200: PublicProductsResponse, 404: ErrorResponse } } },
    async (req) => {
      const { db } = await service.loadContext(req.params.slug);
      return { data: await service.listProducts(db) };
    },
  );

  r.get(
    '/public/:slug/team',
    { config: rl(60), schema: { params: SlugParam, response: { 200: PublicTeamResponse, 404: ErrorResponse } } },
    async (req) => {
      const { db } = await service.loadContext(req.params.slug);
      return { data: await service.listTeam(db) };
    },
  );

  r.get(
    '/public/:slug/gallery',
    { config: rl(60), schema: { params: SlugParam, response: { 200: PublicGalleryResponse, 404: ErrorResponse } } },
    async (req) => {
      const { db } = await service.loadContext(req.params.slug);
      return { data: await service.listGallery(db) };
    },
  );

  r.get(
    '/public/:slug/testimonials',
    { config: rl(60), schema: { params: SlugParam, response: { 200: PublicTestimonialsResponse, 404: ErrorResponse } } },
    async (req) => {
      const { db } = await service.loadContext(req.params.slug);
      return { data: await service.listTestimonials(db) };
    },
  );

  r.get(
    '/public/:slug/employees',
    {
      config: rl(60),
      schema: {
        params: SlugParam,
        querystring: EmployeesQuery,
        response: { 200: EmployeesResponse, 404: ErrorResponse },
      },
    },
    async (req) => {
      const { db, cfg } = await service.loadContext(req.params.slug);
      return { data: await service.getEligibleEmployees(db, cfg, req.query.treatmentId) };
    },
  );

  r.get(
    '/public/:slug/availability',
    {
      config: rl(120),
      schema: {
        params: SlugParam,
        querystring: AvailabilityQuery,
        response: { 200: AvailabilityResponse, 404: ErrorResponse },
      },
    },
    async (req) => {
      const { tenant, db, cfg } = await service.loadContext(req.params.slug);
      return {
        data: await service.getAvailability(tenant, db, cfg, {
          date: req.query.date,
          treatmentId: req.query.treatmentId,
          employeeId: req.query.employeeId ?? null,
        }),
      };
    },
  );

  r.post(
    '/public/:slug/appointments',
    {
      config: rl(20),
      schema: {
        params: SlugParam,
        body: CreateBookingBody,
        response: {
          200: CreateBookingResponse,
          400: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req) => {
      const { tenant, db, cfg } = await service.loadContext(req.params.slug);
      const { manageToken, status, initPoint } = await service.createBooking(tenant, db, cfg, {
        ...req.body,
        ip: req.ip,
        userAgent: req.headers['user-agent'] ?? null,
      });
      return { data: { status, manageToken, ...(initPoint ? { initPoint } : {}) } };
    },
  );

  r.get(
    '/public/:slug/manage/:token',
    { config: rl(60), schema: { params: ManageParam, response: { 200: ManageResponse, 404: ErrorResponse } } },
    async (req) => {
      const { db, cfg } = await service.loadContext(req.params.slug);
      return { data: await service.getManage(db, cfg, req.params.token) };
    },
  );

  r.post(
    '/public/:slug/manage/:token/cancel',
    {
      config: rl(20),
      schema: {
        params: ManageParam,
        response: { 204: Type.Null(), 403: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      const { db, cfg } = await service.loadContext(req.params.slug);
      await service.cancelBooking(db, cfg, req.params.token);
      return reply.status(204).send(null);
    },
  );

  r.get(
    '/public/:slug/manage/:token/availability',
    {
      config: rl(60),
      schema: {
        params: ManageParam,
        querystring: Type.Object({ date: Type.String({ format: 'date' }) }),
        response: { 200: AvailabilityResponse, 404: ErrorResponse },
      },
    },
    async (req) => {
      const { tenant, db, cfg } = await service.loadContext(req.params.slug);
      return {
        data: await service.getRescheduleSlots(tenant, db, cfg, req.params.token, req.query.date),
      };
    },
  );

  r.post(
    '/public/:slug/manage/:token/reschedule',
    {
      config: rl(20),
      schema: {
        params: ManageParam,
        body: RescheduleBody,
        response: { 204: Type.Null(), 403: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      const { tenant, db, cfg } = await service.loadContext(req.params.slug);
      await service.rescheduleBooking(tenant, db, cfg, req.params.token, req.body);
      return reply.status(204).send(null);
    },
  );
}
