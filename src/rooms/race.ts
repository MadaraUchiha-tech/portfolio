/**
 * Twenty bookings for one appointment, played through in simulated time. Every request does what CareSlot does: look
 * whether the time is free, then write the booking. With the lock, it first waits for the doctor's row.
 */
export interface Lane {
	arrives: number;
	/** The doctor's row is locked from here (only with the lock on). */
	looks: number;
	looked: number;
	/** null = the time was taken, nothing was written. */
	booked: number | null;
	ends: number;
}

export function race(people: number, lock: boolean, random: () => number = Math.random): Lane[] {
	const between = (low: number, high: number) => low + (high - low) * random();
	const arrivals = Array.from({ length: people }, () => between(0, 34));
	const order = arrivals.map((_, i) => i).sort((a, b) => (arrivals[a] ?? 0) - (arrivals[b] ?? 0));
	const lanes: Lane[] = arrivals.map((arrives) => ({
		arrives,
		looks: arrives,
		looked: arrives,
		booked: null,
		ends: arrives,
	}));
	if (lock) {
		let free = 0;
		let taken = false;
		for (const i of order) {
			const lane = lanes[i];
			if (!lane) continue;
			lane.looks = Math.max(lane.arrives, free);
			lane.looked = lane.looks + between(5, 9);
			lane.booked = taken ? null : lane.looked + between(14, 22);
			lane.ends = lane.booked ?? lane.looked + 1;
			taken = true;
			free = lane.ends;
		}
		return lanes;
	}
	for (const lane of lanes) {
		lane.looked = lane.looks + between(6, 16);
		lane.ends = lane.looked + between(14, 30);
	}
	// Somebody sees the time as taken only if another booking was completely written before they looked.
	const byLook = [...lanes].sort((a, b) => a.looked - b.looked);
	const written: number[] = [];
	for (const lane of byLook) {
		if (written.some((at) => at <= lane.looked)) lane.ends = lane.looked + 1;
		else {
			lane.booked = lane.ends;
			written.push(lane.ends);
		}
	}
	return lanes;
}
