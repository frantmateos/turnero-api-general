import { Resend } from 'resend';
import { config } from '../config/index.js';

function getResend(): Resend | null {
  if (!config.resendApiKey) return null;
  return new Resend(config.resendApiKey);
}

// ─── Template base ────────────────────────────────────────────────────────────

const year = new Date().getFullYear();

function template(content: string): string {
  return `
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:540px;margin:48px auto 24px;background:white;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,0.08);">

    <div style="background:#7C3AED;padding:28px 40px;">
      <span style="color:white;font-size:22px;font-weight:700;letter-spacing:-0.3px;">Kangu</span>
    </div>

    <div style="padding:36px 40px;">
      ${content}
    </div>

    <div style="padding:20px 40px;background:#fafafa;border-top:1px solid #f0f0f0;">
      <p style="margin:0;color:#aaa;font-size:12px;line-height:1.5;">
        © ${year} Kangu &nbsp;·&nbsp;
        <a href="${config.appUrl}" style="color:#7C3AED;text-decoration:none;">mikangu.com</a>
      </p>
    </div>
  </div>
</body>
</html>`;
}

function btn(href: string, text: string): string {
  return `<a href="${href}" style="display:inline-block;background:#7C3AED;color:white;padding:13px 26px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;margin:20px 0 8px;">${text}</a>`;
}

function h2(text: string): string {
  return `<h2 style="margin:0 0 12px;color:#111;font-size:20px;font-weight:700;line-height:1.3;">${text}</h2>`;
}

function p(text: string): string {
  return `<p style="margin:0 0 14px;color:#555;font-size:15px;line-height:1.6;">${text}</p>`;
}

function small(text: string): string {
  return `<p style="margin:14px 0 0;color:#999;font-size:12px;line-height:1.5;">${text}</p>`;
}

// ─── Envío ────────────────────────────────────────────────────────────────────

async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  const resend = getResend();
  if (!resend) {
    console.log(`[email] RESEND_API_KEY no configurado. Email para ${to}:`);
    console.log(`[email] Asunto: ${subject}`);
    console.log(`[email] Link: ${html.match(/href="([^"]+)"/)?.[1] ?? '(sin link)'}`);
    return;
  }
  await resend.emails.send({ from: config.emailFrom, to, subject, html });
}

// ─── Email 1: Verificación de email ──────────────────────────────────────────

export async function sendVerificationEmail(
  email: string,
  token: string,
  businessName: string,
): Promise<void> {
  const link = `${config.appUrl}/verificar-email?token=${token}`;
  await sendEmail(
    email,
    'Verificá tu cuenta en Kangu',
    template(`
      ${h2('¡Bienvenido a Kangu!')}
      ${p(`Tu consultorio <strong>${businessName}</strong> está listo. Solo falta verificar tu email para empezar a usarlo.`)}
      ${btn(link, 'Verificar mi email')}
      ${small('Este link expira en <strong>24 horas</strong>. Si no creaste una cuenta, ignorá este mensaje.')}
    `),
  );
}

// ─── Email 2: Bienvenida (después de verificar) ───────────────────────────────

export async function sendWelcomeEmail(
  email: string,
  firstName: string,
  tenantId: string,
): Promise<void> {
  const link = `${config.appUrl}/${tenantId}/agenda`;
  await sendEmail(
    email,
    '¡Tu consultorio está activo!',
    template(`
      ${h2(`¡Todo listo, ${firstName}!`)}
      ${p('Tu email fue verificado y tu consultorio ya está activo. Tenés <strong>14 días de prueba gratis</strong> para explorar todo.')}
      ${p('Te recomendamos empezar por:')}
      <ul style="color:#555;font-size:15px;line-height:2;padding-left:20px;margin:0 0 8px;">
        <li>Cargar tus <strong>empleadas</strong></li>
        <li>Agregar tus <strong>tratamientos</strong> con precios</li>
        <li>Configurar la cantidad de <strong>camillas</strong></li>
        <li>¡Crear tu primer turno!</li>
      </ul>
      ${btn(link, 'Ir a mi consultorio →')}
    `),
  );
}

// ─── Email 3: Recuperar contraseña ───────────────────────────────────────────

export async function sendPasswordResetEmail(email: string, token: string): Promise<void> {
  const link = `${config.appUrl}/recuperar-contrasena?token=${token}`;
  await sendEmail(
    email,
    'Recuperar contraseña — Kangu',
    template(`
      ${h2('Recuperar contraseña')}
      ${p('Recibimos un pedido para resetear la contraseña de tu cuenta. Si fuiste vos, hacé click acá:')}
      ${btn(link, 'Crear nueva contraseña')}
      ${small('Este link expira en <strong>1 hora</strong>. Si no pediste esto, ignorá este email — tu contraseña no cambia.')}
    `),
  );
}

// ─── Email 4: Trial por vencer ────────────────────────────────────────────────

export async function sendTrialExpiringEmail(
  email: string,
  firstName: string,
  daysRemaining: number,
): Promise<void> {
  const plural = daysRemaining > 1 ? 's' : '';
  await sendEmail(
    email,
    `Tu prueba gratuita vence en ${daysRemaining} día${plural} — Kangu`,
    template(`
      ${h2('Tu período de prueba está por vencer')}
      ${p(`Hola ${firstName}, te quedan <strong>${daysRemaining} día${plural}</strong> de prueba gratuita en Kangu.`)}
      ${p('Para seguir usando el sistema sin interrupciones, activá tu plan.')}
      ${btn(`${config.appUrl}/planes`, 'Ver planes y precios')}
      ${small('Tus datos están seguros — no se borran si el trial vence.')}
    `),
  );
}
