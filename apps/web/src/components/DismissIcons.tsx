// Gentleface toolbar icons (2026), line-round. MIT notice: public/icons/Gentleface-MIT.txt.
export function CloseIcon() {
  return (
    <svg className="close-icon" viewBox="1.5 1.5 12 12" fill="currentColor" aria-hidden="true">
      <path d="M11.5 2.997C11.636 2.997 11.754 3.047 11.854 3.146C11.951 3.244 12 3.362 12 3.5C12 3.638 11.951 3.756 11.854 3.854L8.207 7.5L11.854 11.146C11.953 11.246 12.003 11.364 12.003 11.5C12.003 11.636 11.953 11.754 11.854 11.854C11.754 11.953 11.636 12.003 11.5 12.003C11.364 12.003 11.246 11.953 11.146 11.854L7.5 8.207L3.854 11.854C3.756 11.951 3.638 12 3.5 12C3.362 12 3.244 11.951 3.146 11.854C3.047 11.754 2.997 11.636 2.997 11.5C2.997 11.364 3.047 11.246 3.146 11.146L6.793 7.5L3.146 3.854C3.047 3.754 2.997 3.636 2.997 3.5C2.997 3.364 3.047 3.246 3.146 3.146C3.246 3.047 3.364 2.997 3.5 2.997C3.636 2.997 3.754 3.047 3.854 3.146L7.5 6.793L11.146 3.146C11.246 3.047 11.364 2.997 11.5 2.997Z" />
    </svg>
  );
}

export function DropdownChevron() {
  return (
    <svg className="vb-chevron" viewBox="1.5 1.5 12 12" fill="currentColor" aria-hidden="true">
      <path d="M11.146 5.146C11.246 5.047 11.364 4.997 11.5 4.997C11.636 4.997 11.754 5.047 11.854 5.146C11.951 5.244 12 5.362 12 5.5C12 5.638 11.951 5.756 11.854 5.854L7.854 9.854C7.754 9.953 7.636 10.003 7.5 10.003C7.364 10.003 7.246 9.953 7.146 9.854L3.146 5.854C3.047 5.754 2.997 5.636 2.997 5.5C2.997 5.364 3.047 5.246 3.146 5.146C3.244 5.049 3.362 5 3.5 5C3.638 5 3.756 5.049 3.854 5.146L7.5 8.793L11.146 5.146Z" />
    </svg>
  );
}

export function CloseButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="btn btn-ghost close-button" aria-label={label} onClick={onClick}>
      <CloseIcon />
    </button>
  );
}
