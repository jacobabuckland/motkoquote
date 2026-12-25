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
      <span className="text-sm font-semibold text-ink">{label}</span>
      <input
        id={inputId}
        aria-invalid={Boolean(error)}
        className={`h-14 rounded-control border-2 bg-canvas px-4 text-base text-ink ${
          error ? "border-red" : "border-line-control"
        } ${className}`}
        {...props}
      />
      {error && <span className="text-sm text-red-ink">{error}</span>}
      {!error && hint && <span className="text-sm text-ink-3">{hint}</span>}
    </label>
  );
};
