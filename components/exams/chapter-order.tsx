"use client";

import { randomUuid, type RoadmapModule, type RoadmapNode } from "@/src/core";

type OrderPatch = { modules: RoadmapModule[] } | { nodes: RoadmapNode[] };

export function ChapterOrder({ modules, nodes, saving, onSave }: {
	modules: RoadmapModule[];
	nodes: RoadmapNode[];
	saving: boolean;
	onSave: (patch: OrderPatch) => void;
}) {
	const chapters = [...modules].sort((a, b) => a.order - b.order);
	function saveChapters(next: RoadmapModule[]) {
		onSave({ modules: next.map((chapter, order) => ({ ...chapter, order })) });
	}

	function arrows(title: string, index: number, length: number, move: (to: number) => void) {
		return ([-1, 1] as const).map(delta => (
			<button key={delta} type="button" className="size-11 shrink-0 rounded-lg border hover:bg-accent"
				aria-label={"Move " + title + (delta < 0 ? " up" : " down")}
				disabled={index + delta < 0 || index + delta >= length}
				onClick={() => move(index + delta)}>{delta < 0 ? "↑" : "↓"}</button>
		));
	}

	return (
		<details className="rounded-xl border bg-card px-4 text-sm">
			<summary className="cursor-pointer py-3 font-medium">My chapter order</summary>
			<p className="text-muted-foreground">This order is yours. Moving topics leaves prerequisites and progress unchanged.</p>
			<fieldset disabled={saving} className="min-w-0 space-y-3 py-3">
				{chapters.map((chapter, i) => {
					const items = nodes.filter(n => n.moduleId === chapter.id);
					return (
						<div key={chapter.id} className="space-y-2 border-t pt-2">
							<form className="flex flex-wrap gap-2" onSubmit={event => {
								event.preventDefault();
								const title = event.currentTarget.elements.namedItem("title") as HTMLInputElement;
								if (title.value.trim()) saveChapters(chapters.map(c => c === chapter ? {...c, title: title.value.trim()} : c));
							}}>
								<input key={chapter.title} name="title" aria-label={"Chapter title " + (i + 1)} required
									defaultValue={chapter.title} className="min-h-11 min-w-0 flex-1 rounded-lg border px-2" />
								<button className="min-h-11 px-2">Rename</button>
								{arrows(chapter.title, i, chapters.length, to => {
									const next = [...chapters];
									next.splice(to, 0, ...next.splice(i, 1));
									saveChapters(next);
								})}
							</form>
							<details>
								<summary className="cursor-pointer py-3">Topics ({items.length})</summary>
								{items.map((item, j) => (
									<div key={item.id} className="flex flex-wrap items-center gap-2 py-1">
										<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{j + 1}. {item.title}</span>
										{chapters.length > 1 && (
											<select aria-label={"Chapter for " + item.title} value={chapter.id}
												className="min-h-11 max-w-[36%] rounded-lg border bg-card px-2"
												onChange={event => onSave({ nodes: nodes.map(n => n === item
													? { ...n, moduleId: event.target.value } : n) })}>
												{chapters.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
											</select>
										)}
										{arrows(item.title, j, items.length, to => {
											const other = items[to]!;
											onSave({ nodes: nodes.map(n => n === item ? other : n === other ? item : n) });
										})}
									</div>
								))}
							</details>
						</div>
					);
				})}
				<form className="flex flex-wrap gap-2" onSubmit={event => {
					event.preventDefault();
					const input = event.currentTarget.elements.namedItem("chapter") as HTMLInputElement;
					if (input.value.trim()) saveChapters([...chapters, {id: randomUuid(), title: input.value.trim(), order: chapters.length}]);
				}}>
					<input name="chapter" required aria-label="New chapter title" placeholder="New chapter title"
						className="min-h-11 min-w-0 flex-1 rounded-lg border px-2" />
					<button className="min-h-11 px-2 font-medium">Add chapter</button>
				</form>
			</fieldset>
		</details>
	);
}
