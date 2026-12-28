"use client";

/**
 * Shared student-friendly formatting & semantic mastery visuals across M1–M5 surfaces.
 * Keep the server snapshot during hydration, then use the device calendar.
 */

import { useSyncExternalStore } from "react";
import { daysUntilDate, examDayKey, type GoalWithReadiness, type MasteryStatus } from "@/src/core";

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Deterministic human-readable short date (e.g. "Nov 19, 2026") — 100% SSR/client locale-safe. */
export function formatShortDate(iso: string | undefined | null): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (!Number.isFinite(d.getTime())) return iso;
	const month = SHORT_MONTHS[d.getUTCMonth()] ?? "Jan";
	const day = d.getUTCDate();
	const year = d.getUTCFullYear();
	return `${month} ${day}, ${year}`;
}

/** Deterministic friendly date label for YYYY-MM-DD calendar buckets (e.g. "Nov 25, 2026"). */
export function formatDateKey(dateKey: string | undefined | null): string {
	if (!dateKey) return "";
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
	if (!match) return formatShortDate(dateKey);
	const year = Number(match[1]);
	const monthIdx = Number(match[2]) - 1;
	const day = Number(match[3]);
	const month = SHORT_MONTHS[monthIdx] ?? "Jan";
	return `${month} ${day}, ${year}`;
}

export const todayDateKey = examDayKey;

export function examDayHeaders() {
	return { "x-lh-timezone-offset": String(new Date().getTimezoneOffset()) };
}

function subscribeDay(notify: () => void) {
	let timer: ReturnType<typeof setTimeout>;
	function schedule() {
		clearTimeout(timer);
		const now = new Date();
		const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
		timer = setTimeout(schedule, midnight.getTime() - now.getTime());
		notify();
	}
	schedule();
	window.addEventListener("focus", schedule);
	return () => {
		clearTimeout(timer);
		window.removeEventListener("focus", schedule);
	};
}

export function useDeviceDay() {
	return useSyncExternalStore(subscribeDay, todayDateKey, () => undefined);
}

export function examCountdownDays({ goal, readiness }: GoalWithReadiness, day?: string) {
	return day && goal.kind === "exam" && goal.examDate
		? daysUntilDate(goal.examDate, day)
		: readiness.daysRemaining;
}

/** True when a YYYY-MM-DD date key is strictly before today (today itself is allowed). */
export function isPastDateKey(dateKey: string | undefined | null, now: Date = new Date()): boolean {
	if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return false;
	return dateKey < todayDateKey(now);
}

/** Unified exam countdown format across Dashboard, Exams Overview, and Exam Workspace. */
export function formatDaysCountdown(
	days: number | null | undefined,
	kind?: "exam" | "learning_goal",
): string {
	if (days === null || days === undefined) {
		return kind === "exam" ? "Date to be set" : "Self-paced";
	}
	if (days < 0) {
		const past = Math.abs(days);
		return past === 1 ? "1 day ago" : `${past} days ago`;
	}
	if (days === 0) return "Exam today";
	if (days === 1) return "1 day left";
	return `${days} days left`;
}

export interface MasteryVisual {
	label: string;
	shortLabel: string;
	color: string;
	softBg: string;
	softBorder: string;
}

/**
 * Distinct, accessible semantic palette for all 5 mastery states so
 * Confident (emerald) and Getting There (sky blue) are never confused.
 */
export const MASTERY_VISUALS: Readonly<Record<MasteryStatus, MasteryVisual>> = {
	consolidated: {
		label: "Confident",
		shortLabel: "Confident",
		color: "#22c55e",
		softBg: "color-mix(in srgb, #22c55e 14%, transparent)",
		softBorder: "color-mix(in srgb, #22c55e 38%, transparent)",
	},
	provisional_independent: {
		label: "Getting There",
		shortLabel: "Getting There",
		color: "#38bdf8",
		softBg: "color-mix(in srgb, #38bdf8 14%, transparent)",
		softBorder: "color-mix(in srgb, #38bdf8 38%, transparent)",
	},
	with_hints: {
		label: "With Hints",
		shortLabel: "With Hints",
		color: "#f59e0b",
		softBg: "color-mix(in srgb, #f59e0b 14%, transparent)",
		softBorder: "color-mix(in srgb, #f59e0b 38%, transparent)",
	},
	watchpoint: {
		label: "Needs Practice",
		shortLabel: "Needs Practice",
		color: "#f43f5e",
		softBg: "color-mix(in srgb, #f43f5e 14%, transparent)",
		softBorder: "color-mix(in srgb, #f43f5e 38%, transparent)",
	},
	untested: {
		label: "Not Started",
		shortLabel: "Not Started",
		color: "var(--muted-foreground)",
		softBg: "color-mix(in srgb, var(--border) 28%, transparent)",
		softBorder: "var(--border)",
	},
};

export function masteryColor(status: MasteryStatus): string {
	return MASTERY_VISUALS[status].color;
}
