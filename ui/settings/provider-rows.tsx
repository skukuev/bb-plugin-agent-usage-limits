import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { experimental_ProviderIcon as ProviderIcon } from "@get-bb/plugin-sdk/app";
import type { orderedProviders } from "../provider-directory";

type ProviderRow = ReturnType<typeof orderedProviders>[number];

export function ProviderRows({ rows, sync, pending, move, toggle }: {
  rows: ProviderRow[];
  sync: boolean;
  pending: boolean;
  move: (ids: string[]) => void;
  toggle: (id: string, enabled: boolean) => void;
}) {
  const ids = rows.map(({ provider }) => provider.id);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (sync || pending || !over || active.id === over.id) return;
        const activeRow = rows.find(({ provider }) => provider.id === String(active.id));
        const overRow = rows.find(({ provider }) => provider.id === String(over.id));
        if (activeRow?.provider.noSubs || overRow?.provider.noSubs) return;
        move(arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))));
      }}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul aria-label="Dashboard providers" className="divide-y divide-border rounded-md border border-border">
          {rows.map((row) => (
            <SortableProviderRow key={row.provider.id} row={row} sync={sync} pending={pending} toggle={toggle} />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function SortableProviderRow({ row: { provider, icon, name }, sync, pending, toggle }: {
  row: ProviderRow;
  sync: boolean;
  pending: boolean;
  toggle: (id: string, enabled: boolean) => void;
}) {
  const inactive = Boolean(provider.noSubs);
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: provider.id, disabled: sync || pending || inactive });

  return (
    <li ref={setNodeRef}
      style={{ transform: transform ? `translateY(${transform.y}px)` : undefined, transition }}
      className={`relative flex min-h-11 items-center gap-2 px-3 py-1 text-sm ${inactive ? "bg-muted/30 text-muted-foreground" : "bg-background"} ${isDragging ? "z-10 shadow-md" : ""}`}>
      {!sync && (
        <button {...attributes} {...listeners} ref={setActivatorNodeRef} type="button" disabled={pending || inactive}
          aria-label={`Reorder ${name}`}
          className="-ml-2 flex h-8 w-7 shrink-0 touch-none cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent">
          <span aria-hidden="true" className="grid grid-cols-2 gap-0.5">
            {[0, 1, 2, 3, 4, 5].map((dot) => <span key={dot} className="size-0.5 rounded-full bg-current" />)}
          </span>
        </button>
      )}
      <span className={`inline-flex shrink-0 ${inactive ? "grayscale opacity-50" : ""}`}>
        <ProviderIcon providerKind="agent" provider={icon} className="size-4 shrink-0" aria-hidden />
      </span>
      <label className={`flex min-w-0 flex-1 items-center justify-between gap-2 ${inactive ? "cursor-default" : "cursor-pointer"}`}>
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className={`min-w-0 break-words font-medium ${inactive ? "text-muted-foreground" : ""}`}>{name}</span>
          {inactive && (
            <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
              No subs
            </span>
          )}
        </span>
        <span className="relative inline-flex shrink-0">
          <input type="checkbox" role="switch" className="peer sr-only"
            checked={inactive ? false : provider.enabled}
            disabled={pending || inactive}
            onChange={(event) => toggle(provider.id, event.currentTarget.checked)} />
          <span aria-hidden="true" className="flex h-4 w-7 items-center rounded-full border border-input bg-muted shadow-xs transition-colors peer-checked:border-transparent peer-checked:bg-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background peer-disabled:opacity-50 peer-checked:[&>span]:translate-x-3 peer-checked:[&>span]:bg-background">
            <span className="size-3 rounded-full bg-foreground transition-transform" />
          </span>
        </span>
      </label>
    </li>
  );
}
