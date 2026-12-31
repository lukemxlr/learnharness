"use client";

import { useState } from "react";
import { Trash2Icon, UnlinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MockExamSimulationSummary } from "@/src/core";

export function PracticeExamActions({
	sim,
	goalId,
	onDelete,
	onUnlink,
}: {
	sim: MockExamSimulationSummary;
	goalId: string;
	onDelete: (simId: string) => void;
	onUnlink: (simId: string) => void;
}) {
	const [confirmDelete, setConfirmDelete] = useState(false);
	if (sim.goalId !== goalId) {
		return (
			<Button
				type="button"
				size="sm"
				variant="outline"
				data-testid={`unlink-exercise-${sim.id}`}
				aria-label={`Unlink ${sim.title}`}
				onClick={() => onUnlink(sim.id)}
				className="min-h-9 [@media(pointer:coarse)]:min-h-11 px-2.5 text-xs gap-1.5"
			>
				<UnlinkIcon className="size-3.5" />
				Unlink
			</Button>
		);
	}
	if (confirmDelete) {
		return (
			<span className="inline-flex items-center gap-1">
				<Button
					type="button"
					size="sm"
					variant="destructive"
					onClick={() => {
						setConfirmDelete(false);
						onDelete(sim.id);
					}}
					className="min-h-9 [@media(pointer:coarse)]:min-h-11 px-2.5 text-xs"
				>
					Delete
				</Button>
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={() => setConfirmDelete(false)}
					className="min-h-9 [@media(pointer:coarse)]:min-h-11 px-2.5 text-xs"
				>
					Cancel
				</Button>
			</span>
		);
	}
	return (
		<button
			type="button"
			aria-label={`Delete ${sim.title}`}
			onClick={() => setConfirmDelete(true)}
			className="flex size-9 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive"
		>
			<Trash2Icon className="size-3.5" />
		</button>
	);
}
