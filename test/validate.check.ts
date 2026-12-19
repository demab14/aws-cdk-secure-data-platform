import { validate } from '../lambda/validate';
const good = { readingId:'a', truckId:'T', timestamp:'2026-12-16T10:00:00Z', temperatureC:18, slumpMm:100 };
console.log('good:', validate(good));
console.log('bad :', validate({ ...good, temperatureC:'warm', extra:1, slumpMm: undefined as any }));
const { slumpMm, ...missing } = good; console.log('miss:', validate(missing));
