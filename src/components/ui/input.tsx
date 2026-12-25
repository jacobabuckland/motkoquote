import { useId, type InputHTMLAttributes } from "react";

type Props = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  hint?: string;
};

export const Input = ({
  label,
  error,
  hint,
  id,
  className = "",
  ...props
}: Props) => {
  const generatedId = useId();
  const inputId = id ?? generatedId;

  return (
    <label htmlFor={inputId} className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-ink-2">{label}</span>
      <input
        id={inputId}
        aria-invalid={Boolean(error)}
        className={`h-11 rounded-control border bg-canvas px-3 text-sm text-ink ${
          error ? "border-red" : "border-line"
        } ${className}`}
        {...props}
      />
      {error && <span className="text-xs text-red">{error}</span>}
      {!error && hint && <span className="text-xs text-ink-3">{hint}</span>}
    </label>
  );
};
