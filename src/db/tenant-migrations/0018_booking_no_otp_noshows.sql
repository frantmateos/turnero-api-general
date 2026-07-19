-- Auto-reserva: sacar el OTP (reserva de un solo paso) + contador de ausencias.

-- El OTP se elimina: la reserva pasa a ser un único request y el exclusion
-- constraint por camilla ya evita el doble-booking, así que el hold y el desafío
-- OTP dejan de existir. Ambas tablas están vacías (eran exclusivas del OTP).
DROP TABLE IF EXISTS booking_verifications;
DROP TABLE IF EXISTS booking_holds;

-- Contador de ausencias por paciente: el staff, al marcar un turno como ausente,
-- lo incrementa; superado el umbral (booking_autoblock_noshows) se bloquea sola
-- del booking online. Las cancelaciones/rechazos NO lo tocan (van por otro camino).
ALTER TABLE clients ADD COLUMN no_show_count integer NOT NULL DEFAULT 0;
