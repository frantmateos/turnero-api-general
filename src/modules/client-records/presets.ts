import type { TemplateDoc } from '../../db/tenant/schema.js';

// Plantillas de arranque por especialidad. La clínica elige una y luego la edita
// libremente. Las `key` de cada campo son únicas dentro del documento porque las
// respuestas del cliente se guardan en un objeto plano keyeado por field.key.
export interface RecordPreset {
  key: string;
  name: string;
  schema: TemplateDoc;
}

export const PRESETS: RecordPreset[] = [
  {
    key: 'generic',
    name: 'Genérica',
    schema: {
      sections: [
        {
          key: 'health',
          label: 'Salud y antecedentes',
          fields: [
            { key: 'allergies', label: 'Alergias', type: 'textarea' },
            { key: 'current_medication', label: 'Medicación actual', type: 'textarea' },
            { key: 'medical_conditions', label: 'Condiciones médicas', type: 'textarea' },
            { key: 'pregnancy', label: 'Embarazo / lactancia', type: 'boolean' },
          ],
        },
        {
          key: 'aesthetic',
          label: 'Antecedentes estéticos',
          fields: [
            { key: 'previous_treatments', label: 'Tratamientos previos', type: 'textarea' },
            { key: 'skin_reactions', label: 'Reacciones o efectos adversos previos', type: 'textarea' },
          ],
        },
      ],
    },
  },
  {
    key: 'laser',
    name: 'Depilación láser',
    schema: {
      sections: [
        {
          key: 'health',
          label: 'Salud y antecedentes',
          fields: [
            { key: 'allergies', label: 'Alergias', type: 'textarea' },
            { key: 'current_medication', label: 'Medicación actual', type: 'textarea' },
            { key: 'pregnancy', label: 'Embarazo / lactancia', type: 'boolean' },
            { key: 'photosensitizing_meds', label: 'Toma medicación fotosensibilizante', type: 'boolean' },
            { key: 'recent_sun_exposure', label: 'Exposición solar reciente', type: 'boolean' },
          ],
        },
        {
          key: 'skin',
          label: 'Piel y zona a tratar',
          fields: [
            {
              key: 'phototype',
              label: 'Fototipo',
              type: 'select',
              options: ['I', 'II', 'III', 'IV', 'V', 'VI'],
            },
            {
              key: 'treatment_areas',
              label: 'Zonas a tratar',
              type: 'multiselect',
              options: ['Axilas', 'Piernas', 'Rostro', 'Bikini', 'Espalda', 'Brazos'],
            },
            {
              key: 'previous_hair_removal',
              label: 'Método de depilación previo',
              type: 'select',
              options: ['Cera', 'Cuchilla', 'Láser', 'Ninguno'],
            },
            { key: 'skin_condition', label: 'Estado de la piel', type: 'text' },
          ],
        },
      ],
    },
  },
  {
    key: 'cosmetology',
    name: 'Cosmetología / facial',
    schema: {
      sections: [
        {
          key: 'health',
          label: 'Salud y antecedentes',
          fields: [
            { key: 'allergies', label: 'Alergias', type: 'textarea' },
            { key: 'current_medication', label: 'Medicación actual', type: 'textarea' },
            { key: 'pregnancy', label: 'Embarazo / lactancia', type: 'boolean' },
          ],
        },
        {
          key: 'skin',
          label: 'Diagnóstico de piel',
          fields: [
            {
              key: 'skin_type',
              label: 'Tipo de piel',
              type: 'select',
              options: ['Seca', 'Grasa', 'Mixta', 'Sensible', 'Normal'],
            },
            {
              key: 'main_concern',
              label: 'Motivo de consulta',
              type: 'multiselect',
              options: ['Acné', 'Manchas', 'Arrugas', 'Deshidratación', 'Rosácea', 'Poros dilatados'],
            },
            { key: 'current_products', label: 'Productos que usa actualmente', type: 'textarea' },
            { key: 'sun_protection', label: 'Usa protección solar a diario', type: 'boolean' },
          ],
        },
      ],
    },
  },
  {
    key: 'injectables',
    name: 'Medicina estética / inyectables',
    schema: {
      sections: [
        {
          key: 'health',
          label: 'Salud y antecedentes',
          fields: [
            { key: 'allergies', label: 'Alergias', type: 'textarea' },
            { key: 'current_medication', label: 'Medicación actual', type: 'textarea' },
            { key: 'anticoagulants', label: 'Toma anticoagulantes', type: 'boolean' },
            { key: 'chronic_conditions', label: 'Enfermedades crónicas', type: 'textarea' },
            { key: 'autoimmune_disease', label: 'Enfermedad autoinmune', type: 'boolean' },
            { key: 'pregnancy', label: 'Embarazo / lactancia', type: 'boolean' },
          ],
        },
        {
          key: 'procedure',
          label: 'Antecedentes del procedimiento',
          fields: [
            { key: 'previous_injectables', label: 'Inyectables previos (producto y zona)', type: 'textarea' },
            { key: 'herpes_history', label: 'Antecedente de herpes labial', type: 'boolean' },
            { key: 'previous_reactions', label: 'Reacciones adversas previas', type: 'textarea' },
          ],
        },
      ],
    },
  },
];

export function findPreset(key: string): RecordPreset | undefined {
  return PRESETS.find((p) => p.key === key);
}
