export function BrandMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M4.5 27.5V10C4.5 6.96 6.96 4.5 10 4.5H22C25.04 4.5 27.5 6.96 27.5 10V16.6L24.5 19.6H10V27.5H4.5ZM10 10V14.4H21.2C21.64 14.4 22 14.04 22 13.6V10.8C22 10.36 21.64 10 21.2 10H10Z"
        className="fill-[#263C34] dark:fill-[#FAFBF8]"
      />
      <path
        d="M12.8 22.3H27.5V24.7L24.7 27.5H12.8V22.3Z"
        className="fill-[#B66A44] dark:fill-[#D4845A]"
      />
    </svg>
  );
}
