import type { PlanetId } from './solar-planets';

/**
 * Lightweight zero-dependency J2000 mean-longitude Keplerian ephemeris for the 8 solar planets.
 * Keeps HomePage free of astronomy-engine (~62 KB) while providing realistic live heliocentric
 * orbital angles (accurate within ~1-2 degrees for visual Solar System Orrery alignment).
 */

type OrbitalElement = {
  /** Mean longitude at J2000.0 (degrees) */
  L0: number;
  /** Mean orbital motion (degrees per Julian century) */
  ratePerCentury: number;
  /** Orbital eccentricity */
  e: number;
  /** Longitude of perihelion (degrees) */
  perihelion: number;
};

const J2000_ELEMENTS: Record<PlanetId, OrbitalElement> = {
  mercury: { L0: 252.2509, ratePerCentury: 149472.6746, e: 0.2056, perihelion: 77.4561 },
  venus: { L0: 181.9798, ratePerCentury: 58517.8157, e: 0.0068, perihelion: 131.5637 },
  earth: { L0: 100.4664, ratePerCentury: 35999.3728, e: 0.0167, perihelion: 102.9373 },
  mars: { L0: 355.433, ratePerCentury: 19140.2993, e: 0.0934, perihelion: 336.0602 },
  jupiter: { L0: 34.3515, ratePerCentury: 3034.9057, e: 0.0485, perihelion: 14.3312 },
  saturn: { L0: 50.0774, ratePerCentury: 1222.1138, e: 0.0555, perihelion: 93.0572 },
  uranus: { L0: 314.055, ratePerCentury: 428.4669, e: 0.0463, perihelion: 173.0052 },
  neptune: { L0: 304.3487, ratePerCentury: 218.4862, e: 0.009, perihelion: 48.1203 },
};

const DEG2RAD = Math.PI / 180;
const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);

/**
 * Returns live heliocentric ecliptic longitude (in radians, [0, 2π)) for each planet at `date`.
 * Solves Kepler's equation to 2nd order in eccentricity for accurate Mars/Mercury alignment.
 */
export function computeRealHeliocentricAngles(date: Date = new Date()): Record<PlanetId, number> {
  const daysSinceJ2000 = (date.getTime() - J2000_MS) / 86_400_000;
  const centuries = daysSinceJ2000 / 36525;

  const out = {} as Record<PlanetId, number>;
  (Object.keys(J2000_ELEMENTS) as PlanetId[]).forEach((id) => {
    const el = J2000_ELEMENTS[id];
    const meanLonDeg = el.L0 + el.ratePerCentury * centuries;
    const meanAnomalyRad = (((meanLonDeg - el.perihelion) % 360) + 360) % 360 * DEG2RAD;
    // Equation of center up to O(e^2)
    const eqCenter =
      (2 * el.e - 0.25 * el.e * el.e * el.e) * Math.sin(meanAnomalyRad) +
      1.25 * el.e * el.e * Math.sin(2 * meanAnomalyRad);
    const trueLonRad = ((meanLonDeg * DEG2RAD + eqCenter) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
    out[id] = trueLonRad;
  });

  return out;
}
