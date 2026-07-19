-- El OTP de auto-reserva se envía por email (no por WhatsApp, para no incurrir en
-- el costo por template). El desafío deja de estar atado al teléfono: renombramos
-- la columna a `recipient` (canal-agnóstico: hoy es el email). La tabla está
-- vacía en todos los tenants, así que el rename no toca datos.
ALTER TABLE booking_verifications RENAME COLUMN phone TO recipient;
