import { useId, type SelectHTMLAttributes } from "react";

type Props = SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
};

export const Select = ({ label, id, className = "", children, ...props }: Props) => {
  const generatedId = useId();
  const selectId = id ?? generatedId;

  return (
    <label htmlFor={selectId} className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold text-ink">{label}</span>
      <select
        id={selectId}
        className={`h-14 rounded-control border-2 border-line-control bg-canvas px-4 text-base text-ink ${className}`}
        {...props}
      >
        {children}
      </select>
    </label>
  );
};
