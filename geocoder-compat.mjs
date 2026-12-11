import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';

const originalFetch = globalThis.fetch;
const PHOTON_BASE = 'https://photon.komoot.io/api/';
const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = String(process.env.GEMINI_MODEL || 'gemini-3.7-flash').trim();
const mapsAi = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;
const reverseGeocodeCache = new Map();
const REVERSE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function normalize(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[「」『』]/g, '')
    .replace(/\s+/gu, '')
    .trim()
    .toLowerCase();
}

function detectAdministrativeType(query) {
  const normalized = normalize(query);
  if (/(都|道|府|県)$/u.test(normalized)) return 'state';
  if (/市$/u.test(normalized)) return 'city';
  if (/(町|村)$/u.test(normalized)) return normalized.endsWith('町') ? 'town' : 'village';
  if (/区$/u.test(normalized)) return 'district';
  return null;
}

function getFeatureText(properties = {}) {
  return [
    properties.name,
    properties.city,
    properties.district,
    properties.county,
    properties.state,
    properties.country
  ].filter(Boolean).join(' ');
}

function isAdministrativeFeature(feature, preferredType) {
  const properties = feature?.properties || {};
  const osmKey = String(properties.osm_key || '').toLowerCase();
  const osmValue = String(properties.osm_value || '').toLowerCase();
  const type = String(properties.type || '').toLowerCase();

  if (osmKey === 'place') {
    if (preferredType === 'city' && ['city', 'municipality'].includes(osmValue)) return true;
    if (preferredType === 'town' && ['town', 'municipality'].includes(osmValue)) return true;
    if (preferredType === 'village' && ['village', 'municipality'].includes(osmValue)) return true;
    if (preferredType === 'district' && ['district', 'borough', 'suburb'].includes(osmValue)) return true;
    if (!preferredType && ['city', 'town', 'village', 'municipality'].includes(osmValue)) return true;
  }

  if (preferredType === 'state' && ['state', 'province'].includes(osmValue)) return true;
  if (type === preferredType) return true;
  return false;
}

function toNominatimShape(data, query) {
  const features = Array.isArray(data?.features) ? data.features : [];
  const preferredType = detectAdministrativeType(query);
  const queryNorm = normalize(query);

  const scored = features.map((feature, index) => {
    const coordinates = feature?.geometry?.coordinates || [];
    const properties = feature?.properties || {};
    const lat = Number(coordinates[1]);
    const lon = Number(coordinates[0]);
    const name = normalize(properties.name);
    const combined = normalize(getFeatureText(properties));

    let score = Number(properties.importance || 0) || 0;
    if (name === queryNorm) score += 8;
    else if (combined.includes(queryNorm)) score += 4;
    if (isAdministrativeFeature(feature, preferredType)) score += 6;
    if (preferredType === 'city' && ['city', 'municipality'].includes(String(properties.osm_value || '').toLowerCase())) score += 3;
    if (preferredType === 'town' && ['town', 'municipality'].includes(String(properties.osm_value || '').toLowerCase())) score += 3;
    if (preferredType === 'village' && ['village', 'municipality'].includes(String(properties.osm_value || '').toLowerCase())) score += 3;
    if (preferredType === 'district' && ['district', 'borough'].includes(String(properties.osm_value || '').toLowerCase())) score += 3;

    return { feature, score, index, lat, lon };
  });

  return scored
    .filter(item => Number.isFinite(item.lat) && Number.isFinite(item.lon))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3)
    .map(({ feature, lat, lon }) => {
      const properties = feature?.properties || {};
      const displayName = [
        properties.name,
        properties.city,
        properties.district,
        properties.state,
        properties.country
      ].filter(Boolean).join(', ') || query;

      return {
        lat: String(lat),
        lon: String(lon),
        display_name: displayName,
        namedetails: properties
      };
    });
}

function parseJsonObject(value) {
  const cleaned = String(value || '')
    .replace(new RegExp('\\x60{3}json\\s*', 'gi'), '')
    .replace(new RegExp('\\x60{3}\\s*', 'g'), '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function normalizeGeminiAddress(value) {
  if (!value || typeof value !== 'object') return null;
  const prefecture = String(value.prefecture || value.state || '').trim().slice(0, 30);
  const municipality = String(
    value.city || value.municipality || value.town || value.village || ''
  ).trim().slice(0, 60);

  const validPrefecture = /^(北海道|東京都|京都府|大阪府|.{2,3}県)$/u.test(prefecture);
  const validMunicipality = /(?:市|区|町|村)$/u.test(municipality);
  if (!validPrefecture && !validMunicipality) return null;

  const displayName = String(value.displayName || (prefecture + municipality)).trim().slice(0, 120);
  return {
    address: {
      state: validPrefecture ? prefecture : '',
      city: validMunicipality ? municipality : ''
    },
    display_name: displayName || (prefecture + municipality)
  };
}

async function reverseGeocodeWithGeminiMaps(lat, lon) {
  if (!mapsAi) return null;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await mapsAi.models.generateContent({
      model: GEMINI_MODEL,
      contents: [
        'Google マップの地理情報を使い、次の緯度・経度が属する日本の行政区画を確認してください。',
        '緯度: ' + lat,
        '経度: ' + lon,
        '都道府県名と市区町村名を特定してください。市がない地域では町名または村名を city に入れてください。',
        '座標と一致する行政区画を確認できない場合、推測せず空文字にしてください。',
        '説明文やMarkdownは付けず、次のJSON形式だけで返してください。',
        '{"prefecture":"愛媛県","city":"八幡浜市","displayName":"愛媛県八幡浜市"}'
      ].join('\n'),
      config: {
        tools: [{ googleMaps: {} }],
        toolConfig: {
          retrievalConfig: {
            latLng: { latitude: lat, longitude: lon },
            languageCode: 'ja'
          }
        },
        temperature: 0.1,
        maxOutputTokens: 220,
        abortSignal: controller.signal
      }
    });

    const result = normalizeGeminiAddress(parseJsonObject(response?.text));
    if (!result) {
      console.warn('Gemini Maps did not return a usable municipality for ' + lat + ',' + lon);
      return null;
    }
    console.log('Gemini Maps reverse geocode: ' + lat + ',' + lon + ' -> ' + result.display_name);
    return result;
  } catch (error) {
    console.error('Gemini Maps reverse geocoding failed:', error?.message || error);
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function reverseGeocodeWithPhoton(lat, lon, init) {
  const photonUrl = new URL('https://photon.komoot.io/reverse');
  photonUrl.searchParams.set('lat', String(lat));
  photonUrl.searchParams.set('lon', String(lon));
  photonUrl.searchParams.set('lang', 'ja');

  try {
    const response = await originalFetch(photonUrl, {
      ...init,
      headers: {
        ...(init?.headers || {}),
        Accept: 'application/json',
        'User-Agent': 'inaka-power-chat-map/1.0'
      }
    });
    if (!response.ok) {
      console.error('Photon reverse geocoding failed: ' + response.status);
      return null;
    }

    const data = await response.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    const feature = features.find(item => {
      const props = item?.properties || {};
      return Boolean(props.state && (props.city || props.district || props.county || props.name));
    }) || features[0];
    const properties = feature?.properties || {};
    const prefecture = String(properties.state || '').trim();
    const municipality = String(
      properties.city ||
      properties.county ||
      properties.district ||
      (/(city|town|village|municipality)/i.test(String(properties.type || properties.osm_value || '')) ? properties.name : '') ||
      ''
    ).trim();

    if (!prefecture && !municipality) return null;
    const displayName = [municipality, prefecture, properties.country].filter(Boolean).join(', ');
    console.log('Photon reverse geocode fallback: ' + lat + ',' + lon + ' -> ' + displayName);
    return {
      address: { state: prefecture, city: municipality },
      display_name: displayName
    };
  } catch (error) {
    console.error('Photon reverse geocoding failed:', error?.message || error);
    return null;
  }
}

function jsonResponse(data) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

globalThis.fetch = async (input, init) => {
  const requestUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url || '';

  if (requestUrl.startsWith('https://nominatim.openstreetmap.org/reverse')) {
    const originalUrl = new URL(requestUrl);
    const lat = Number(originalUrl.searchParams.get('lat'));
    const lon = Number(originalUrl.searchParams.get('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return originalFetch(input, init);
    }

    const cacheKey = lat.toFixed(5) + ',' + lon.toFixed(5);
    const cached = reverseGeocodeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return jsonResponse(cached.value);
    if (cached) reverseGeocodeCache.delete(cacheKey);

    let result = await reverseGeocodeWithGeminiMaps(lat, lon);
    if (!result) result = await reverseGeocodeWithPhoton(lat, lon, init);
    if (!result) return originalFetch(input, init);

    reverseGeocodeCache.set(cacheKey, {
      value: result,
      expiresAt: Date.now() + REVERSE_CACHE_TTL_MS
    });
    if (reverseGeocodeCache.size > 1000) {
      reverseGeocodeCache.delete(reverseGeocodeCache.keys().next().value);
    }
    return jsonResponse(result);
  }

  if (!requestUrl.startsWith('https://nominatim.openstreetmap.org/search')) {
    return originalFetch(input, init);
  }

  const originalUrl = new URL(requestUrl);
  const query = originalUrl.searchParams.get('q') || '';
  if (!query) return originalFetch(input, init);

  const preferredType = detectAdministrativeType(query);
  const photonUrl = new URL(PHOTON_BASE);
  photonUrl.searchParams.set('q', preferredType ? (query + ', Japan') : query);
  photonUrl.searchParams.set('limit', preferredType ? '8' : (originalUrl.searchParams.get('limit') || '3'));
  photonUrl.searchParams.set('lang', 'ja');

  try {
    const response = await originalFetch(photonUrl, {
      ...init,
      headers: {
        ...(init?.headers || {}),
        Accept: 'application/json',
        'User-Agent': 'inaka-power-chat-map/1.0'
      }
    });

    if (!response.ok) return response;

    const data = await response.json();
    const converted = toNominatimShape(data, query);
    console.log('Geocoder compatibility: ' + (preferredType ? (preferredType + ' query') : 'general query') + ' -> Photon query="' + query + '" results=' + converted.length);

    return new Response(JSON.stringify(converted), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    console.error('Geocoder compatibility failed:', error);
    return originalFetch(input, init);
  }
};
