// The one generic form for every converter's options. No per-converter UI code exists.
import { useId } from 'react';
import {
  isVisible,
  type OptionField,
  type OptionValue,
  type OptionValues,
} from '../../../shared/options.ts';
import { SizeInput } from './size-input.tsx';

function Field({
  field,
  value,
  onChange,
}: {
  field: OptionField;
  value: OptionValue;
  onChange(v: OptionValue): void;
}) {
  const id = useId();
  const help = field.help ? <p className="field-help">{field.help}</p> : null;
  switch (field.kind) {
    case 'enum':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <select id={id} value={String(value)} onChange={(e) => onChange(e.target.value)}>
            {field.choices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          {help}
        </div>
      );
    case 'number':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <div className="number-row">
            <input
              id={id}
              type="number"
              min={field.min}
              max={field.max}
              step={field.step}
              value={typeof value === 'number' ? value : field.default}
              onChange={(e) => {
                const n = e.target.valueAsNumber;
                if (Number.isFinite(n)) onChange(Math.min(field.max, Math.max(field.min, n)));
              }}
            />
            {field.unit && <span className="unit">{field.unit}</span>}
          </div>
          {help}
        </div>
      );
    case 'boolean':
      return (
        <div className="field field-check">
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
          />
          <label htmlFor={id}>{field.label}</label>
          {help}
        </div>
      );
    case 'size':
      return (
        <SizeInput
          label={field.label}
          value={typeof value === 'number' ? value : null}
          onChange={onChange}
          {...(field.help ? { help: field.help } : {})}
        />
      );
    case 'text':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <input
            id={id}
            type="text"
            value={typeof value === 'string' ? value : ''}
            placeholder={field.placeholder}
            pattern={field.pattern}
            onChange={(e) => onChange(e.target.value)}
          />
          {help}
        </div>
      );
    case 'color':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <input
            id={id}
            type="color"
            value={typeof value === 'string' ? value : field.default}
            onChange={(e) => onChange(e.target.value)}
          />
          {help}
        </div>
      );
  }
}

export function OptionForm({
  fields,
  values,
  onChange,
}: {
  fields: readonly OptionField[];
  values: OptionValues;
  onChange(values: OptionValues): void;
}) {
  if (fields.length === 0) return <p className="muted">This conversion has no options.</p>;
  return (
    <div className="option-form">
      {fields
        .filter((f) => isVisible(f, values))
        .map((f) => (
          <Field
            key={f.key}
            field={f}
            value={values[f.key] ?? f.default}
            onChange={(v) => onChange({ ...values, [f.key]: v })}
          />
        ))}
    </div>
  );
}
