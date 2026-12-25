import { useId, type TextareaHTMLAttributes } from "react";

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label: string;
  error?: string;
  hint?: string;
};

export const Textarea = ({
  label,
  error,
  hint,
  id,
  className = "",
  ...props
}: Props) => {
  const generatedId = useId();
  const textareaId = id ?? generatedId;

  return (
    <label htmlFor={textareaId} className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold text-ink">{label}</span>
      <textarea
        id={textareaId}
        aria-invalid={Boolean(error)}
        className={`min-h-28 rounded-control border-2 bg-canvas px-4 py-3 text-base text-ink ${
          error ? "border-red" : "border-line-control"
        } ${className}`}
        {...props}
      />
      {error && <span className="text-sm text-red-ink">{error}</span>}
      {!error && hint && <span className="text-sm text-ink-3">{hint}</span>}
    </label>
  );
};
