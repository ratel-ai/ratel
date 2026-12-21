// Prints a damped spring from 0 to 1 as a CSS linear() easing, for the rail icon scenes
// (src/components/console/shell/motion/). CSS can't read a timing function from a variable
// inside @keyframes, so a scene writes the samples out.
//   node scripts/spring-easing.mjs <zeta> <omega> [samples]
//   bouncy 0.42 13 (~23% overshoot) · soft 0.62 11 (~8%) · wobble 0.24 21 (~46%)
// x(t) = 1 - e^(-ζωt)(cos ω_d t + ζω/ω_d sin ω_d t), t in [0, 1], ω_d = ω √(1 - ζ²).

const [zeta, omega, samples = 26] = process.argv.slice(2).map(Number);
if (!(zeta > 0 && zeta < 1 && omega > 0)) {
  console.error("usage: node scripts/spring-easing.mjs <zeta 0..1> <omega> [samples]");
  process.exit(1);
}
const wd = omega * Math.sqrt(1 - zeta * zeta);
const points = Array.from({ length: samples + 1 }, (_, i) => {
  if (i === samples) return "1";
  const t = i / samples;
  const x =
    1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
  return String(Math.round(x * 1000) / 1000);
});
console.log(`linear(${points.join(", ")})`);
