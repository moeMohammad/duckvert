import type { OptionField } from '../../shared/options.ts';
import type { ConverterDescriptor } from '../types.ts';

export const TEXT_DOCS = ['doc', 'docx', 'odt', 'rtf', 'txt'];
export const SHEETS = ['xls', 'xlsx', 'ods'];
export const SLIDES = ['ppt', 'pptx', 'odp'];

const PDF_OPTIONS: OptionField[] = [
  {
    key: 'pageRange',
    label: 'Pages',
    kind: 'text',
    pattern: '\\s*(\\d+\\s*(-\\s*\\d*)?\\s*(,\\s*\\d+\\s*(-\\s*\\d*)?\\s*)*)?',
    placeholder: 'All pages, or e.g. 1-3, 7',
    default: '',
  },
  {
    key: 'imageQuality',
    label: 'Image quality',
    kind: 'number',
    min: 1,
    max: 100,
    step: 1,
    default: 90,
  },
  {
    key: 'pdfa',
    label: 'PDF/A-2b (for archiving)',
    kind: 'boolean',
    default: false,
  },
];

export const officeDescriptor: ConverterDescriptor = {
  id: 'office',
  lane: 'office',
  engine: 'libreoffice',
  routes: [
    {
      op: 'convert',
      from: TEXT_DOCS,
      to: ['pdf', 'docx', 'odt', 'rtf', 'txt'],
      arity: 'one-to-one',
    },
    { op: 'convert', from: SHEETS, to: ['pdf', 'xlsx', 'ods'], arity: 'one-to-one' },
    { op: 'convert', from: ['xls', 'ods'], to: ['csv'], arity: 'one-to-one' },
    { op: 'convert', from: SLIDES, to: ['pdf', 'pptx', 'odp'], arity: 'one-to-one' },
    { op: 'convert', from: ['pdf'], to: ['docx'], arity: 'one-to-one' },
  ],
  options(route): OptionField[] {
    return route.to === 'pdf' ? PDF_OPTIONS : [];
  },
};
