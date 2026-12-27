import { expect, type Page, test } from "@playwright/test";

/** Nothing on this page may fail quietly: every test also fails on an error in the console. */
test.beforeEach(({ page }) => {
	page.on("pageerror", (error) => {
		throw error;
	});
	page.on("console", (message) => {
		if (message.type() === "error") throw new Error(message.text());
	});
});

/** Two more pictures, so that a room itself has noticed that it is on the screen. */
const noticed = (page: Page) =>
	page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

const open = async (page: Page, room: string) => {
	await page.goto(`/#${room}`);
	await expect(page.locator("html")).toHaveClass(/is-built/);
	await expect(page.locator(`#${room}`)).toBeInViewport();
	await noticed(page);
};

test("the name is there as text, whether or not it moves", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Navjeet Singh");
	await expect(page.getByRole("navigation").getByRole("link")).toHaveCount(7);
});

test("a round of who is talking ends with a comparison", async ({ page }) => {
	test.setTimeout(90_000);
	await open(page, "fumetti");
	await page.getByRole("button", { name: "Play with sound" }).click();
	const face = page.getByRole("button", { name: "Top right is speaking" });
	await face.click();
	await expect(face).toHaveAttribute("aria-pressed", "true");
	await page.keyboard.press("1");
	await expect(face).toHaveAttribute("aria-pressed", "false");
	await expect(page.getByRole("heading", { name: "My model" })).toBeVisible({ timeout: 60_000 });
	await expect(page.locator(".strip-row")).toHaveCount(3);
	await page.getByRole("button", { name: "Watch with captions" }).click();
	await expect(page.locator(".speech:visible").first()).toBeVisible({ timeout: 30_000 });
});

test("turning a byte changes the answer, and hints lead through all of them", async ({ page }) => {
	await open(page, "bhttp");
	const answer = page.locator(".wire-answer");
	await expect(answer).toHaveText("200");
	await page.getByRole("button", { name: "Byte 12: 47 G" }).click();
	await page.keyboard.press("ArrowRight");
	await expect(answer).toHaveText("405");
	await page.getByRole("button", { name: "Put it back" }).click();
	await expect(answer).toHaveText("200");
	const hint = page.getByRole("button", { name: "Give me a hint" });
	for (let i = 0; i < 4; i++) {
		await hint.click();
		await page.keyboard.press("ArrowRight");
	}
	await expect(hint).toBeHidden();
	await expect(page.locator(".wire-found .is-seen")).toHaveCount(6);
});

test("the laws move with the pointer and with the keyboard", async ({ page }) => {
	await open(page, "quanta");
	const sum = page.locator(".laws-sum");
	await expect(sum).toHaveText("1 + αβ = 0.85");
	const pad = page.locator(".laws-pad");
	const box = await pad.boundingBox();
	if (!box) throw new Error("The square is not on the page");
	await page.mouse.click(box.x + box.width * 0.95, box.y + box.height * 0.95);
	await expect(sum).toContainText("−");
	const before = await sum.textContent();
	await page.keyboard.press("ArrowLeft");
	await expect(sum).not.toHaveText(before ?? "");
});

test("the four wrong lines add up to £16.15", async ({ page }) => {
	await open(page, "clawback");
	const room = page.locator("#clawback");
	await room.getByRole("button", { name: /^Chicken breast/ }).click();
	await expect(room.getByText("exactly as agreed")).toBeVisible();
	for (const name of [/^Plum/, /^Olive/, /^Butter/, /^Fuel/])
		await room.getByRole("button", { name }).click();
	await expect(room.locator(".bill-sum")).toHaveText("£16.15");
	await expect(room.getByText(/All of it, in \d+ seconds/)).toBeVisible();
});

test("twenty at once double-book, twenty in a queue do not", async ({ page }) => {
	await open(page, "careslot");
	await page.getByRole("button", { name: "Book as all 20" }).click();
	await expect(page.getByText(/^\d+ patients were told/)).toBeVisible({ timeout: 10_000 });
	await page.getByRole("switch").check();
	await expect(page.getByText("One patient has the appointment.")).toBeVisible({ timeout: 10_000 });
});

test("one key pays nothing, two keys pay", async ({ page }) => {
	await open(page, "twokey");
	await page.keyboard.down("a");
	await expect(page.getByText("Asha said yes. Now it needs Bilal.")).toBeVisible();
	await page.keyboard.down("l");
	await expect(page.getByText("Paid.")).toBeVisible();
	await page.getByRole("button", { name: "Ask again" }).click();
	await expect(page.getByText("The money hasn't moved.")).toBeVisible();
});

test("a key that was let go elsewhere is not held any more", async ({ page }) => {
	await open(page, "twokey");
	await page.keyboard.down("a");
	await expect(page.getByText("Asha said yes. Now it needs Bilal.")).toBeVisible();
	await page.evaluate(() => document.querySelector("#fumetti")?.scrollIntoView({ behavior: "instant" }));
	await expect(page.locator("#twokey")).not.toBeInViewport();
	await page.keyboard.up("a");
	await page.waitForTimeout(2700);
	await page.evaluate(() => document.querySelector("#twokey")?.scrollIntoView({ behavior: "instant" }));
	await expect(page.locator("#twokey")).toBeInViewport();
	await noticed(page);
	await expect(page.getByText("The money hasn't moved.")).toBeVisible();
	await page.keyboard.press("l");
	await expect(page.getByText("Bilal said yes. Now it needs Asha.")).toBeVisible();
});

test("the booking button keeps the keyboard focus", async ({ page }) => {
	await open(page, "careslot");
	const book = page.getByRole("button", { name: "Book as all 20" });
	await expect(page.getByText(/^\d+ patients were told/)).toBeVisible({ timeout: 10_000 });
	await book.focus();
	await page.keyboard.press("Enter");
	await expect(book).toHaveAttribute("aria-disabled", "true");
	await expect(book).toBeFocused();
});

test("with reduced motion, the laws still say what they do", async ({ browser }) => {
	const page = await browser.newPage({ reducedMotion: "reduce" });
	await page.goto("http://localhost:5320/#quanta");
	await expect(page.locator(".laws-said")).toHaveText(/^(Calm|Restless|Storm|Still)|^Here the waves/, {
		timeout: 15_000,
	});
});

test("a link to a room lands exactly on it", async ({ page }) => {
	for (const room of ["bhttp", "careslot", "twokey"]) {
		await page.goto("about:blank");
		await page.goto(`/#${room}`);
		await expect(page.locator("html")).toHaveClass(/is-built/);
		await expect
			.poll(() =>
				page.locator(`#${room}`).evaluate((one) => Math.abs(Math.round(one.getBoundingClientRect().top))),
			)
			.toBeLessThanOrEqual(1);
	}
});

for (const [name, width, height] of [
	["a phone", 360, 740],
	["a phone on its side", 740, 360],
	["a tablet", 820, 1180],
	["a wide screen", 1920, 1080],
] as const)
	test(`nothing sticks out on ${name}`, async ({ page }) => {
		await page.setViewportSize({ width, height });
		await page.goto("/");
		await page.waitForFunction(() => document.querySelector(".key"));
		expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(
			0,
		);
		const small = await page.evaluate(() =>
			[...document.querySelectorAll<HTMLElement>("main a, main button, .actions a")]
				.filter((one) => one.offsetParent && !one.matches(".bill-row"))
				.map((one) => ({
					text: one.textContent?.trim().slice(0, 30),
					...one.getBoundingClientRect().toJSON(),
				}))
				.filter((one) => one.height < 43 || one.width < 40),
		);
		expect(small).toEqual([]);
	});

test("without a graphics card, every word is still there", async ({ browser }) => {
	const page = await (await browser.newContext()).newPage();
	await page.addInitScript(() => {
		const real = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (
			this: HTMLCanvasElement,
			kind: string,
			...rest: unknown[]
		) {
			return kind === "webgl2" ? null : Reflect.apply(real, this, [kind, ...rest]);
		} as typeof real;
	});
	await page.goto("http://localhost:5320/");
	await expect(page.locator(".hero")).not.toHaveClass(/is-running/);
	await expect(page.locator("#quanta")).toHaveClass(/is-still/);
	await expect(page.locator(".laws-said")).toHaveText("Here the waves would roll out from their centres.");
});

test("a graphics card that disappears leaves words and pictures behind", async ({ page }) => {
	await open(page, "quanta");
	const ran = await page.evaluate(() => {
		const lose = (selector: string) =>
			document
				.querySelector<HTMLCanvasElement>(selector)
				?.getContext("webgl2")
				?.getExtension("WEBGL_lose_context");
		const both = [lose(".hero-canvas"), lose(".universe-canvas")];
		for (const one of both) one?.loseContext();
		return both.every(Boolean);
	});
	test.skip(!ran, "This computer has no WebGL to lose");
	await expect(page.locator("#quanta")).toHaveClass(/is-still/);
	await expect(page.locator(".hero")).not.toHaveClass(/is-running/);
	// Neither a new size nor time brings the empty canvas back over the heading.
	await page.setViewportSize({ width: 900, height: 700 });
	await page.waitForTimeout(400);
	await expect(page.locator(".hero")).not.toHaveClass(/is-running/);
});

test("a recording that doesn't load can be tried again", async ({ browser }) => {
	const page = await browser.newPage();
	await page.route("**/meeting.mp4", (route) => route.abort());
	await page.goto("http://localhost:5320/#fumetti");
	await page.getByRole("button", { name: "Play with sound" }).click();
	await expect(page.getByText("The recording didn't load.")).toBeVisible();
	await page.unroute("**/meeting.mp4");
	await page.getByRole("button", { name: "Try again" }).click();
	await expect(page.getByText("Tap whoever is speaking.")).toBeVisible();
	await expect(page.locator(".comic")).toHaveClass(/is-on/);
});
