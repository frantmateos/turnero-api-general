# Plantillas de Meta — teléfono de contacto en `reminder_formal` y `reminder_cancelacion_v2`

Se agregó la frase **"Ante cualquier consulta, puede comunicarse al {{N}}."** a los
templates 2 (`formal` → `reminder_formal`) y 4 (`formal_cancellation` → `reminder_cancelacion_v2`).

Meta exige variables posicionales **sin huecos**, por eso el número de teléfono es:

| Template UI | Meta name | Variable del teléfono | Total de variables |
|---|---|---|---|
| 2 | `reminder_formal` | `{{6}}` | 6 |
| 4 | `reminder_cancelacion_v2` | `{{7}}` | 7 |

## Estado (aplicado en Meta el 2026-07-14)

- `reminder_formal` (id `1377745250876694`) — **editado**, en revisión (PENDING). Al aprobarse pasa a 6 variables.
- `reminder_cancelacion_v2` (id `1724009532169966`) — **creado**, en revisión (PENDING). Reemplaza al viejo `reminder_cancelacion` (que quedó PENDING desde 2026-07-13 y Meta no deja editar en revisión).
- `reminder_cancelacion` (viejo, id `1060967036876664`) — obsoleto; borrar cuando `_v2` esté APPROVED.
- WABA ID: `1792952818361095`.

## ⚠️ Orden de despliegue (no romper prod)

1. **Primero** editar/aprobar los templates en Meta (script o Business Manager).
2. **Esperar** a que AMBOS queden en estado **APPROVED**.
3. **Recién ahí** desplegar el código que manda el parámetro extra.

Si el código se despliega antes de la aprobación, todos los envíos de los templates
2 y 4 fallan con error **132000** (cantidad de parámetros), marcado como **fallo
permanente** (no reintenta). Los templates 1 (`casual`) y 3 (`short`) no cambian.

> Tenants que ya tenían el template 2/4 seleccionado y **sin** teléfono cargado: el
> job **omite** el envío y lo loguea (no rompe, no marca fallo permanente); se
> reanuda solo apenas carguen el número en Configuración. El campo es obligatorio en
> la UI a partir de ahora.

## Texto final para pegar en el Business Manager

### `reminder_formal` (es_AR, UTILITY) — Body

```
Hola {{1}}, le recordamos su turno de {{2}} el día {{3}} a las {{4}} hs en {{5}}. Muchas gracias.

Ante cualquier consulta, puede comunicarse al {{6}}. ¡Muchas gracias!
```

> Nota: Meta no permite que el body **termine** en una variable, por eso la frase
> cierra con "¡Muchas gracias!" después del número.

Botones (Quick reply): `Sí, asistiré` / `No podré asistir`
Ejemplos de variables: María · Limpieza facial · lunes 7 de julio · 15:30 · Estética Bella · +54 351 123-4567

### `reminder_cancelacion_v2` (es_AR, UTILITY) — Body

```
Hola {{1}},

Le recordamos su turno de {{2}} el día {{3}} a las {{4}} hs en {{5}}.

Le informamos que las cancelaciones solo se aceptan hasta las {{6}} hs del día anterior al turno; pasado ese horario, la sesión se considerará realizada y deberá ser abonada. Agradecemos su comprensión.

Ante cualquier consulta, puede comunicarse al {{7}}. ¡Muchas gracias!
```

Botones (Quick reply): `Sí, asistiré` / `No podré asistir`
Ejemplos de variables: María · Limpieza facial · lunes 7 de julio · 15:30 · Estética Bella · 20 · +54 351 123-4567

## Alternativa por API (Graph API)

```bash
# 1) Exportar credenciales (el WABA ID se saca del Business Manager; no está en la config de la app)
export WHATSAPP_ACCESS_TOKEN=...            # System User con whatsapp_business_management
export WHATSAPP_BUSINESS_ACCOUNT_ID=...     # WABA ID

# 2) Dry-run (no modifica nada, solo muestra qué haría)
tsx scripts/wa-update-templates.mts

# 3) Aplicar la edición (queda en revisión de Meta)
tsx scripts/wa-update-templates.mts --apply

# 4) Verificar aprobación antes de desplegar
#    GET /{WABA_ID}/message_templates?fields=name,status
```

## Verificación post-aprobación

```bash
# Smoke test real (requiere que el destino esté permitido en modo sandbox)
tsx scripts/wa-smoke-test.mts +549XXXXXXXXXX formal
tsx scripts/wa-smoke-test.mts +549XXXXXXXXXX formal_cancellation
```
