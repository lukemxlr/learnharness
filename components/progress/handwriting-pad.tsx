"use client";

import { useEffect, useRef, useState } from "react";
import { EraserIcon, HighlighterIcon, PenToolIcon, RotateCcwIcon, SaveIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";

type ToolKind = "pen" | "highlighter" | "eraser";

export function HandwritingPad({
	disabled = false,
	onSaved,
	onCancel,
}: {
	disabled?: boolean;
	onSaved: (attachment: { attachmentId: string; label: string; mimeType: string }) => void;
	onCancel: () => void;
}) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const drawingRef = useRef(false);
	const [tool, setTool] = useState<ToolKind>("pen");
	const [hasInk, setHasInk] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
	}, []);

	function pointerCoords(e: React.PointerEvent<HTMLCanvasElement>) {
		const canvas = canvasRef.current!;
		const rect = canvas.getBoundingClientRect();
		return {
			x: ((e.clientX - rect.left) / rect.width) * canvas.width,
			y: ((e.clientY - rect.top) / rect.height) * canvas.height,
		};
	}

	function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
		if (disabled || saving) return;
		const canvas = canvasRef.current;
		const ctx = canvas?.getContext("2d");
		if (!canvas || !ctx) return;
		canvas.setPointerCapture(e.pointerId);
		drawingRef.current = true;
		const { x, y } = pointerCoords(e);
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.lineCap = "round";
		ctx.lineJoin = "round";
		if (tool === "eraser") {
			ctx.strokeStyle = "#ffffff";
			ctx.lineWidth = 18;
			ctx.globalAlpha = 1;
		} else if (tool === "highlighter") {
			ctx.strokeStyle = "#facc15";
			ctx.lineWidth = 14;
			ctx.globalAlpha = 0.35;
		} else {
			ctx.strokeStyle = "#18181b";
			ctx.lineWidth = 2.6;
			ctx.globalAlpha = 1;
		}
		ctx.lineTo(x + 0.1, y + 0.1);
		ctx.stroke();
		setHasInk(true);
	}

	function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
		if (!drawingRef.current) return;
		const ctx = canvasRef.current?.getContext("2d");
		if (!ctx) return;
		const { x, y } = pointerCoords(e);
		ctx.lineTo(x, y);
		ctx.stroke();
	}

	function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
		if (!drawingRef.current) return;
		drawingRef.current = false;
		const canvas = canvasRef.current;
		if (canvas?.hasPointerCapture(e.pointerId)) {
			canvas.releasePointerCapture(e.pointerId);
		}
	}

	function clearCanvas() {
		const canvas = canvasRef.current;
		const ctx = canvas?.getContext("2d");
		if (!canvas || !ctx) return;
		ctx.globalAlpha = 1;
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		setHasInk(false);
		setError("");
	}

	async function saveSketch() {
		const canvas = canvasRef.current;
		if (!canvas || !hasInk) {
			setError("Draw a note before saving.");
			return;
		}
		setSaving(true);
		setError("");
		try {
			const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
			if (!blob) throw new Error("Could not render handwritten note.");
			const label = `handwriting-note-${new Date().toISOString().slice(0, 10)}.png`;
			const file = new File([blob], label, { type: "image/png" });
			const uploaded = await uploadAttachmentFile(file);
			onSaved({ attachmentId: uploaded.id, label, mimeType: "image/png" });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save handwritten note.");
		} finally {
			setSaving(false);
		}
	}

	return (
		<div data-testid="journal-handwriting-pad" className="space-y-2 rounded-xl border border-border bg-card p-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap gap-1.5">
					<Button
						type="button"
						size="sm"
						variant={tool === "pen" ? "default" : "outline"}
						onClick={() => setTool("pen")}
						className="min-h-11 gap-1 text-xs"
					>
						<PenToolIcon className="size-3.5" aria-hidden="true" />
						<span>Pen</span>
					</Button>
					<Button
						type="button"
						size="sm"
						variant={tool === "highlighter" ? "default" : "outline"}
						onClick={() => setTool("highlighter")}
						className="min-h-11 gap-1 text-xs"
					>
						<HighlighterIcon className="size-3.5" aria-hidden="true" />
						<span>Highlight</span>
					</Button>
					<Button
						type="button"
						size="sm"
						variant={tool === "eraser" ? "default" : "outline"}
						onClick={() => setTool("eraser")}
						className="min-h-11 gap-1 text-xs"
					>
						<EraserIcon className="size-3.5" aria-hidden="true" />
						<span>Eraser</span>
					</Button>
				</div>
				<Button type="button" size="sm" variant="ghost" onClick={clearCanvas} className="min-h-11 gap-1 text-xs">
					<RotateCcwIcon className="size-3.5" aria-hidden="true" />
					<span>Clear</span>
				</Button>
			</div>

			<canvas
				ref={canvasRef}
				width={760}
				height={280}
				aria-label="Handwritten note pad"
				data-testid="journal-handwriting-canvas"
				onPointerDown={handlePointerDown}
				onPointerMove={handlePointerMove}
				onPointerUp={handlePointerUp}
				onPointerCancel={handlePointerUp}
				className="w-full touch-none rounded-lg border border-border bg-white cursor-crosshair"
			/>

			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}

			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					size="sm"
					disabled={disabled || saving || !hasInk}
					data-testid="journal-handwriting-save"
					onClick={() => void saveSketch()}
					className="min-h-11 gap-1 text-xs"
				>
					<SaveIcon className="size-3.5" aria-hidden="true" />
					<span>{saving ? "Saving…" : "Attach handwritten note (private)"}</span>
				</Button>
				<Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel} className="min-h-11 text-xs">
					Cancel
				</Button>
			</div>
		</div>
	);
}
