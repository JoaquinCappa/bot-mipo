export * from './enums.js';
export * from './schemas.js';

export function calcularConfiabilidad(asistencias: number, bajasTardias: number): number {
  const total = asistencias + bajasTardias;
  if (total <= 0) return 100;
  return Math.round((asistencias / total) * 100);
}
