// 生成界面用的图案（全部自绘）：令牌形按钮边框和铜印图标。改完运行 node make.mjs，输出到 online/pages/art/
import fs from "node:fs";
import path from "node:path";

const out = path.resolve(import.meta.dirname, "../../online/pages/art");
fs.mkdirSync(out, { recursive: true });
const write = (name, text) => fs.writeFileSync(path.join(out, name + ".svg"), text.replace(/\n\s*/g, "") + "\n");

const GOLD = `<linearGradient id="g" x2="0" y2="1"><stop stop-color="#fbe7b2"/><stop offset=".35" stop-color="#d3ad68"/><stop offset=".6" stop-color="#8d6530"/><stop offset="1" stop-color="#c99f5a"/></linearGradient>`;

// ── 令牌边框：144×72，四角各 24 不拉伸，中间拉伸 ──
const W = 144, H = 72;
/** 四角内凹的外形，inset 是离边缘多远 */
const plaque = (inset, notch) => {
	const a = inset, b = inset + notch, r = W - inset, q = W - inset - notch, d = H - inset, c = H - inset - notch;
	return `M${b} ${a}H${q}V${a + notch / 2}H${r - notch / 2 + 0}V${b}H${r}V${c}H${r - notch / 2}V${d - notch / 2}H${q}V${d}H${b}V${d - notch / 2}H${a + notch / 2}V${c}H${a}V${b}H${a + notch / 2}V${a + notch / 2}H${b}Z`;
};
/** 四角的回纹 */
const fret = `<path id="f" d="M10 21V10H21M14 19V14H19" fill="none" stroke="url(#g)" stroke-width="1.4"/><use href="#f" transform="matrix(-1 0 0 1 ${W} 0)"/><use href="#f" transform="matrix(1 0 0 -1 0 ${H})"/><use href="#f" transform="matrix(-1 0 0 -1 ${W} ${H})"/>`;
const faces = {
	bronze: ["#7c5530", "#4e3219", "#2e1b0d"],
	red: ["#cf5239", "#9c2f20", "#57130c"],
	jade: ["#64a085", "#3a6b54", "#1a382b"],
	stone: ["#c3ccae", "#93a184", "#5d6a50"],
	dark: ["#4a3a2c", "#2e2219", "#1a120c"],
};
for (const [name, [top, middle, bottom]] of Object.entries(faces))
	write(`button-${name}`, `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
		<defs>${GOLD}<linearGradient id="b" x2="0" y2="1"><stop stop-color="${top}"/><stop offset=".5" stop-color="${middle}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>
		<path d="${plaque(1, 10)}" fill="#120a05"/>
		<path d="${plaque(2, 10)}" fill="url(#g)"/>
		<path d="${plaque(4.500, 9)}" fill="url(#b)" stroke="#1b0f07" stroke-width="1"/>
		<path d="M16 6.500H${W - 16}" stroke="#fff" stroke-opacity=".28"/>
		${fret}
	</svg>`);

// ── 铜印图标：64×64 ──
const seal = (content, [top, bottom] = ["#7c5530", "#2e1b0d"]) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
	<defs>${GOLD}<radialGradient id="b" cy=".3" r=".8"><stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></radialGradient></defs>
	<circle cx="32" cy="32" r="31" fill="#120a05"/><circle cx="32" cy="32" r="30" fill="url(#g)"/><circle cx="32" cy="32" r="26" fill="url(#b)" stroke="#1b0f07"/>
	<circle cx="32" cy="32" r="23.500" fill="none" stroke="#d3ad68" stroke-opacity=".45"/>
	<g fill="none" stroke="#f8e3ad" stroke-width="3.200" stroke-linecap="round" stroke-linejoin="round">${content}</g>
</svg>`;
write("seal", seal(""));
write("seal-red", seal("", ["#c04a34", "#57130c"]));
write("menu", seal(`<path d="M20 23H44M20 32H44M20 41H44"/>`));
write("help", seal(`<path d="M24.500 25.500a7.500 7.500 0 1 1 11 6.600c-2.600 1.400-3.500 2.900-3.500 5.400"/><path d="M32 44.500v.1" stroke-width="4.500"/>`));
write("record", seal(`<path d="M21 19H40a4 4 0 0 1 4 4V45H25a4 4 0 0 1-4-4Z"/><path d="M27 27H38M27 33H38M27 39H34" stroke-width="2.600"/>`));
write("smile", seal(`<circle cx="32" cy="32" r="14"/><path d="M26 28v.1M38 28v.1" stroke-width="4"/><path d="M25 35.500c3.500 5.500 10.500 5.500 14 0"/>`));
write("flower", seal(`<path d="M32 34c-7 0-10-4-10-11 4 0 6 1 7 3 0-4 1-6 3-8 2 2 3 4 3 8 1-2 3-3 7-3 0 7-3 11-10 11Z"/><path d="M32 34V47M32 43c-4 0-6-1-8-4M32 40c3 0 5-1 7-3" stroke-width="2.800"/>`));
write("robe", seal(`<path d="M26 18 17 24 21 31 24 29V46H40V29L43 31 47 24 38 18C37 22 27 22 26 18Z"/><path d="M32 22V46" stroke-width="2.200"/>`));
write("friends", seal(`<circle cx="26" cy="26" r="6"/><path d="M15 45c0-8 5-12 11-12s11 4 11 12"/><path d="M38 21a5.500 5.500 0 0 1 0 11M42 36c4 1.500 6.500 5 6.500 9" stroke-width="2.800"/>`));
write("cards", seal(`<rect x="19" y="21" width="16" height="22" rx="2" transform="rotate(-10 27 32)"/><rect x="29" y="20" width="16" height="22" rx="2" transform="rotate(10 37 31)" fill="#4e3219"/>`));
write("chat", seal(`<path d="M19 21H45V39H33L26 46V39H19Z"/><path d="M26 28H38M26 33H34" stroke-width="2.600"/>`));

// 整理手牌：令牌边框里画三张展开的牌
write("sort", `<svg xmlns="http://www.w3.org/2000/svg" width="110" height="40" viewBox="0 0 110 40">
	<defs>${GOLD}<linearGradient id="b" x2="0" y2="1"><stop stop-color="#7c5530"/><stop offset="1" stop-color="#2e1b0d"/></linearGradient></defs>
	<path d="M7 1H103V4H106V7H109V33H106V36H103V39H7V36H4V33H1V7H4V4H7Z" fill="url(#g)" stroke="#120a05"/>
	<path d="M8 3.500H102V6H104V8H106.500V32H104V34H102V36.500H8V34H6V32H3.500V8H6V6H8Z" fill="url(#b)"/>
	<g fill="#2e1b0d" stroke="#f8e3ad" stroke-width="2.200" stroke-linejoin="round"><rect x="22" y="11" width="13" height="18" rx="1.500" transform="rotate(-18 28 29)"/><rect x="28" y="10" width="13" height="18" rx="1.500"/><rect x="34" y="11" width="13" height="18" rx="1.500" transform="rotate(18 41 29)"/></g>
	<path d="M66 13H92M66 20H86M66 27H80" stroke="#f8e3ad" stroke-width="3" stroke-linecap="round"/>
</svg>`);
// 窄的一种，只有牌
write("sort-small", `<svg xmlns="http://www.w3.org/2000/svg" width="56" height="38" viewBox="0 0 56 38">
	<defs>${GOLD}<linearGradient id="b" x2="0" y2="1"><stop stop-color="#7c5530"/><stop offset="1" stop-color="#2e1b0d"/></linearGradient></defs>
	<rect x="1" y="1" width="54" height="36" rx="4" fill="url(#g)" stroke="#120a05"/><rect x="3.500" y="3.500" width="49" height="31" rx="2.500" fill="url(#b)"/>
	<g fill="#2e1b0d" stroke="#f8e3ad" stroke-width="2.200" stroke-linejoin="round"><rect x="15" y="10" width="13" height="18" rx="1.500" transform="rotate(-18 21 28)"/><rect x="21.500" y="9" width="13" height="18" rx="1.500"/><rect x="28" y="10" width="13" height="18" rx="1.500" transform="rotate(18 35 28)"/></g>
</svg>`);
console.log(fs.readdirSync(out).join(" "));
