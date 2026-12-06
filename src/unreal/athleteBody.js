import faces from './feminineBodyFaces.json' with { type: 'json' };

export const hasFeminineBody = (faceId) => faces.includes(faceId);
