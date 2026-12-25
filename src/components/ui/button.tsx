import type { ButtonHTMLAttributes } from "react";
import * as haptics from "@/lib/haptics";

// Variants:
//  - primary:   the single most important action on a screen (green, 56px)
//  - hivis:     "talk to motko" or "this needs you": a hi-vis fill with ink on it
//  - secondary: any other real action (48px)
//  - tertiary:  low-emphasis text action
//  - danger:    destructive actions (red)
type Variant = "primary" | "hivis" | "secondary" | "tertiary" | "danger";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-busy'> & {
  variant?: Variant;
  loading?: boolean;
  success?: boolean;
};

// Every variant carries a press fill and a press scale: on touch there is no
// hover. A working or unavailable control loses its label colour, never its
// contrast, so disabled uses the muted pair rather than opacity.
const base =
  "inline-flex items-center justify-center gap-2 rounded-pill text-base font-semibold transition-colors duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:border-transparent disabled:bg-muted-fill disabled:text-muted-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-green";

const variantClasses: Record<Variant, string> = {
  primary: "h-14 bg-green text-white hover:bg-green-press active:bg-green-press px-7",
  hivis: "h-14 bg-hivis text-ink hover:brightness-95 active:brightness-90 px-7",
  secondary: "h-12 bg-surface text-ink hover:bg-surface-press active:bg-surface-press px-6",
  tertiary: "h-12 text-ink-2 hover:text-ink hover:bg-surface active:bg-surface px-4",
  danger: "h-12 bg-red text-white hover:bg-red-ink active:bg-red-ink px-6",
};

// Exported so non-<button> elements (e.g. next/link) can share the exact
// same visual treatment as a real button.
export const buttonClass = (variant: Variant = "primary", className = "") =>
  `${base} ${variantClasses[variant]} ${className}`;

const Spinner = () => (
  <svg
    role="status"
    className="spinner inline-block h-4 w-4 animate-spin"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <circle
      className="opacity-25"
      cx="12"
      cy="12"
      r="10"
      stroke="currentColor"
      strokeWidth="4"
    />
    <path
      className="opacity-75"
      fill="currentColor"
      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
    />
  </svg>
);

const CheckMark = () => (
  <svg
    className="check inline-block h-4 w-4"
    aria-label="check"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M20 6L9 17l-5-5"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const Button = ({
  variant = "primary",
  className = "",
  loading,
  success,
  onClick,
  children,
  ...props
}: Props) => {
  // Legacy path: when neither loading nor success is passed, render byte-identical DOM
  if (!loading && !success) {
    const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
      if (variant === "primary" || variant === "hivis") {
        haptics.tap();
      }
      onClick?.(e);
    };

    return (
      <button
        className={buttonClass(variant, className)}
        onClick={handleClick}
        {...props}
      >
        {children}
      </button>
    );
  }

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    // Prevent clicks when loading
    if (loading) {
      e.preventDefault();
      return;
    }
    if (variant === "primary" || variant === "hivis") {
      haptics.tap();
    }
    onClick?.(e);
  };

  // Loading wins when both loading and success are true
  const showLoading = loading;
  const showSuccess = success && !loading;

  return (
    <button
      className={`${buttonClass(variant, className)} ${
        showSuccess ? "button-success" : ""
      } ${showLoading ? "pointer-events-none" : ""} relative`}
      onClick={handleClick}
      {...props}
      aria-busy={loading || undefined}
    >
      {/* Always render children to preserve width */}
      <span
        className={`inline-flex items-center justify-center gap-2 ${
          showLoading || showSuccess ? "opacity-0" : ""
        }`}
      >
        {children}
      </span>
      {/* Absolutely positioned spinner/check overlays */}
      {showLoading && (
        <span className="absolute inset-0 inline-flex items-center justify-center">
          <Spinner />
        </span>
      )}
      {showSuccess && (
        <span className="absolute inset-0 inline-flex items-center justify-center">
          <CheckMark />
        </span>
      )}
    </button>
  );
};
