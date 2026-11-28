export function Switch({ checked, onChange, label, disabled = false, large = false }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean; large?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`switch${large ? ' switch-lg' : ''}`}
      onClick={() => onChange(!checked)}
    />
  );
}
