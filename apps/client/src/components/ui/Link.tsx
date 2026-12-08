export function Link({ content, newTab, href }: {
  content?: string,
  href: string,
  newTab: boolean
}) {
  return (
    <a
      className="underline decoration-line-strong underline-offset-2 transition-colors hover:decoration-current hover:text-fg"
      href={href}
      target={newTab ? "_blank" : undefined}
      rel={newTab ? "noopener noreferrer" : undefined}
    >
      {content ?? href}
    </a>
  );
}