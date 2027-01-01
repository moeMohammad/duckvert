import type { OptionField } from '../../shared/options.ts';
import { marginsField, PAGE_SIZE_FIELD } from '../markup/descriptor.ts';
import type { ConverterDescriptor } from '../types.ts';

export const DATA_FORMATS = ['csv', 'tsv', 'json', 'yaml', 'xml', 'xlsx'];
export const TABULAR = ['csv', 'tsv', 'xlsx'];
export const TREE = ['json', 'yaml', 'xml'];
const XML_NAME = '[A-Za-z_][A-Za-z0-9_.-]*';

export function dataFields(from: string, to: string): OptionField[] {
  const f: OptionField[] = [];
  if (TABULAR.includes(from))
    f.push({ key: 'header', label: 'First row is a header', kind: 'boolean', default: true });
  if (from === 'csv') {
    f.push({
      key: 'delimiter',
      label: 'Delimiter',
      kind: 'enum',
      choices: [
        { value: 'auto', label: 'Detect' },
        { value: ',', label: 'Comma' },
        { value: ';', label: 'Semicolon' },
        { value: 'tab', label: 'Tab' },
        { value: '|', label: 'Pipe' },
      ],
      default: 'auto',
    });
  }
  // A PDF shows every value as it is written in the file, so there is nothing to detect.
  if ((from === 'csv' || from === 'tsv') && to !== 'pdf') {
    f.push({
      key: 'detectTypes',
      label: 'Detect numbers and true/false',
      kind: 'boolean',
      default: true,
      help: 'Values with leading zeros or more than 15 digits always stay text.',
    });
  }
  if (from === 'xlsx') {
    f.push(
      {
        key: 'sheet',
        label: 'Sheet',
        kind: 'enum',
        choices: [
          { value: 'first', label: 'First sheet' },
          { value: 'all', label: 'All sheets' },
          { value: 'name', label: 'Sheet named…' },
        ],
        default: 'first',
      },
      {
        key: 'sheetName',
        label: 'Sheet name',
        kind: 'text',
        default: '',
        showIf: { key: 'sheet', equals: 'name' },
      },
    );
  }
  if (to === 'csv') {
    f.push({
      key: 'delimiterOut',
      label: 'Output delimiter',
      kind: 'enum',
      choices: [
        { value: ',', label: 'Comma' },
        { value: ';', label: 'Semicolon' },
        { value: 'tab', label: 'Tab' },
        { value: '|', label: 'Pipe' },
      ],
      default: ',',
    });
  }
  if (to === 'csv' || to === 'tsv') {
    f.push({
      key: 'bom',
      label: 'Add byte-order mark (for Excel)',
      kind: 'boolean',
      default: false,
    });
  }
  if (to === 'pdf')
    f.push(
      PAGE_SIZE_FIELD,
      {
        key: 'orientation',
        label: 'Orientation',
        kind: 'enum',
        choices: [
          { value: 'auto', label: 'Automatic' },
          { value: 'portrait', label: 'Portrait' },
          { value: 'landscape', label: 'Landscape' },
        ],
        default: 'auto',
        help: 'Automatic turns the page for a wide table.',
      },
      marginsField('narrow'),
    );
  if (TREE.includes(to))
    f.push({
      key: 'indent',
      label: 'Indent',
      kind: 'number',
      min: 0,
      max: 8,
      step: 1,
      unit: 'spaces',
      default: 2,
    });
  if (to === 'xml') {
    f.push(
      { key: 'rootName', label: 'Root element', kind: 'text', pattern: XML_NAME, default: 'rows' },
      { key: 'rowName', label: 'Row element', kind: 'text', pattern: XML_NAME, default: 'row' },
    );
  }
  return f;
}

export const dataDescriptor: ConverterDescriptor = {
  id: 'data',
  lane: 'light',
  routes: [
    { op: 'convert', from: DATA_FORMATS, to: DATA_FORMATS, arity: 'one-to-one' },
    { op: 'convert', from: ['csv'], to: ['pdf'], arity: 'one-to-one' },
  ],
  options: (route) => dataFields(route.from[0] ?? '', route.to),
};
