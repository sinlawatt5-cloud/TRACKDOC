"use client";

import { useCallback, useId, useRef, useState } from "react";
import { Check, ChevronDown, PencilLine } from "lucide-react";
import { Select } from "radix-ui";

const customValue = "__custom__";

export function DocumentChoiceField({ label, placeholder, customPlaceholder, options, value, onChange,
  disabled, required, maxLength, wide }: {
  label: string;
  placeholder: string;
  customPlaceholder: string;
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  maxLength: number;
  wide?: boolean;
}) {
  const id = useId();
  const [custom, setCustom] = useState(false);
  const customInput = useRef<HTMLInputElement>(null);
  const focusCustom = useRef(false);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const setTrigger = useCallback((node: HTMLButtonElement | null) => {
    if (node) setPortal(node.closest("dialog"));
  }, []);
  const selected = custom || (value && !options.includes(value)) ? customValue : value;

  return <div className={"field document-choice" + (wide ? " span" : "")}>
    <label id={id + "-label"} htmlFor={id}>{label}</label>
    <Select.Root value={selected} disabled={disabled} onValueChange={(next) => {
      const useCustom = next === customValue;
      setCustom(useCustom);
      focusCustom.current = useCustom;
      onChange(useCustom ? "" : next);
    }}>
      <Select.Trigger id={id} aria-labelledby={id + "-label"} aria-required={required} className="document-choice-trigger"
        ref={setTrigger}>
        <Select.Value placeholder={placeholder} />
        <Select.Icon asChild><ChevronDown size={17} aria-hidden /></Select.Icon>
      </Select.Trigger>
      <Select.Portal container={portal}>
        <Select.Content position="popper" align="start" sideOffset={6} collisionPadding={12} className="document-choice-menu"
          onCloseAutoFocus={(event) => {
            if (!focusCustom.current) return;
            focusCustom.current = false;
            if (customInput.current) {
              event.preventDefault();
              customInput.current.focus();
            }
          }}>
          <Select.Viewport className="document-choice-options">
            {options.map((option) => <Select.Item key={option} value={option} className="document-choice-option">
              <Select.ItemText>{option}</Select.ItemText>
              <Select.ItemIndicator className="document-choice-check"><Check size={16} aria-hidden /></Select.ItemIndicator>
            </Select.Item>)}
            <Select.Separator className="document-choice-separator" />
            <Select.Item value={customValue} className="document-choice-option document-choice-custom">
              <PencilLine size={16} aria-hidden />
              <Select.ItemText>กรอกข้อมูลด้วยตัวเอง</Select.ItemText>
              <Select.ItemIndicator className="document-choice-check"><Check size={16} aria-hidden /></Select.ItemIndicator>
            </Select.Item>
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
    {selected === customValue && <input className="document-choice-input" ref={customInput} aria-label={label + " (กรอกเอง)"}
      value={value} onChange={(event) => onChange(event.target.value)} placeholder={customPlaceholder}
      required={required} disabled={disabled} maxLength={maxLength} />}
  </div>;
}
