// The one generic form for every converter's options. No per-converter UI code exists.
import { useId, useState } from 'react';
import {
  isVisible,
  type OptionField,
  type OptionValue,
  type OptionValues,
} from '../../../shared/options.ts';
import { SizeInput } from './size-input.tsx';

type NumberField = Extract<OptionField, { kind: 'number' }>;

/**
 * What is typed stays as typed until the field is left: on the way to 800 there is an 8, which
 * may be below the minimum. Only a number inside the limits is passed on.
 */
function NumberInput({
  id,
  field,
  value,
  onChange,
}: {
  id: string;
  field: NumberField;
  value: number;
  onChange(v: number): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(field.max, Math.max(field.min, n));
  const commit = () => {
    if (draft !== null && draft !== '') onChange(clamp(Number(draft)));
    setDraft(null);
  };
  return (
    <input
      id={id}
      type="number"
      min={field.min}
      max={field.max}
      step={field.step}
      value={draft ?? value}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = e.target.valueAsNumber;
        if (n === clamp(n)) onChange(n);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
    />
  );
}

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
            <NumberInput
              id={id}
              field={field}
              value={typeof value === 'number' ? value : field.default}
              onChange={onChange}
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
