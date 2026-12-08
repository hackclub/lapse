export function ShelfHeader({ title, description, icon }: {
  title: string,
  description: string,
  icon: string
}) {
  return (
    <div className="flex items-center gap-3 w-full h-min">
      <img src={icon} alt="" className="block w-10 h-10" />

      <div className="flex flex-col">
        <h1 className="font-semibold text-xl">{title}</h1>
        <p className="text-sm text-muted">{description}</p>
      </div>
    </div>
  );
}
