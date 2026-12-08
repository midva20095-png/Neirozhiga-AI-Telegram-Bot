// Сохранённые результаты генерации для кабинета. В базу попадает только готовый файл,
// не исходное фото пользователя. Слишком большой файл не сохраняем: ответ пользователю при этом остаётся.

const KEEP = 30;
const LIMITS = {
    image: 8 * 1024 * 1024,
    video: 48 * 1024 * 1024,
    audio: 8 * 1024 * 1024
};

const MPEG1_RATES = [44100, 48000, 32000];
const MPEG2_RATES = [22050, 24000, 16000];
const MPEG25_RATES = [11025, 12000, 8000];
const MPEG1_KBPS = {
    3: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0],
    2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0],
    1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
};
const MPEG2_KBPS = {
    3: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0],
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
    1: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]
};

function mpegFrameLength(buffer, offset) {
    if (!buffer || offset < 0 || offset + 4 > buffer.length) return 0;
    if (buffer[offset] !== 0xff || (buffer[offset + 1] & 0xe0) !== 0xe0) return 0;
    const version = (buffer[offset + 1] >> 3) & 0x03;
    const layer = (buffer[offset + 1] >> 1) & 0x03;
    if (version === 1 || layer === 0) return 0;
    const bitrateIndex = (buffer[offset + 2] >> 4) & 0x0f;
    const sampleIndex = (buffer[offset + 2] >> 2) & 0x03;
    if (bitrateIndex === 0 || bitrateIndex === 15 || sampleIndex === 3) return 0;
    const rate = (version === 3 ? MPEG1_RATES : version === 2 ? MPEG2_RATES : MPEG25_RATES)[sampleIndex];
    const kbps = (version === 3 ? MPEG1_KBPS : MPEG2_KBPS)[layer][bitrateIndex];
    if (!rate || !kbps) return 0;
    const bitrate = kbps * 1000;
    const padding = (buffer[offset + 2] >> 1) & 0x01;
    let length;
    if (layer === 3) length = Math.floor((12 * bitrate) / rate + padding) * 4;
    else if (layer === 1 && version !== 3) length = Math.floor((72 * bitrate) / rate + padding);
    else length = Math.floor((144 * bitrate) / rate + padding);
    if (length < 5 || offset + length > buffer.length) return 0;
    return length;
}

function id3End(buffer) {
    if (!buffer || buffer.length < 10) return 0;
    if (buffer.slice(0, 3).toString('ascii') !== 'ID3') return 0;
    const major = buffer[3];
    const flags = buffer[5];
    if (major === 2) {
        if (flags !== 0) return 0;
    } else if (major === 3) {
        if (flags & 0x1f) return 0;
    } else if (major === 4) {
        if (flags & 0x0f) return 0;
    } else {
        return 0;
    }
    const sizeBytes = [buffer[6], buffer[7], buffer[8], buffer[9]];
    if (sizeBytes.some(item => item & 0x80)) return 0;
    const size = (sizeBytes[0] << 21) | (sizeBytes[1] << 14) | (sizeBytes[2] << 7) | sizeBytes[3];
    let end = 10 + size;
    if (major === 4 && (flags & 0x10)) end += 10;
    if (end > buffer.length) return 0;
    return end;
}

function wavAudio(buffer) {
    if (!buffer || buffer.length < 44) return false;
    if (buffer.slice(0, 4).toString('ascii') !== 'RIFF' || buffer.slice(8, 12).toString('ascii') !== 'WAVE') return false;
    const container = 8 + buffer.readUInt32LE(4);
    if (container < 44) return false;
    const limit = Math.min(buffer.length, container);
    let offset = 12;
    let fmt = false;
    let data = false;
    while (offset + 8 <= limit) {
        const id = buffer.slice(offset, offset + 4).toString('ascii');
        const size = buffer.readUInt32LE(offset + 4);
        const padded = size + (size & 1);
        if (padded > limit - (offset + 8)) return false;
        if (id === 'fmt ') {
            if (size < 16) return false;
            const format = buffer.readUInt16LE(offset + 8);
            const channels = buffer.readUInt16LE(offset + 10);
            const rate = buffer.readUInt32LE(offset + 12);
            const known = format === 1 || format === 3 || format === 6 || format === 7 || format === 0xfffe;
            if (!known || channels < 1 || channels > 8 || rate < 8000 || rate > 384000) return false;
            fmt = true;
        } else if (id === 'data') {
            if (size < 1) return false;
            data = true;
        }
        if (fmt && data) return true;
        offset += 8 + padded;
    }
    return false;
}

function oggAudio(buffer) {
    return !!(buffer && buffer.length >= 5 && buffer.slice(0, 4).toString('ascii') === 'OggS' && buffer[4] === 0);
}

function m4aAudio(buffer) {
    if (!buffer || buffer.length < 12 || buffer.slice(4, 8).toString('ascii') !== 'ftyp') return false;
    const brand = buffer.slice(8, 12).toString('ascii');
    return brand === 'M4A ' || brand === 'M4B ';
}

function audioMime(buffer) {
    if (!buffer) return '';
    if (wavAudio(buffer)) return 'audio/wav';
    if (oggAudio(buffer)) return 'audio/ogg';
    if (m4aAudio(buffer)) return 'audio/mp4';
    if (buffer.length >= 3 && buffer.slice(0, 3).toString('ascii') === 'ID3') {
        const tagEnd = id3End(buffer);
        if (!tagEnd || tagEnd >= buffer.length) return '';
        return mpegFrameLength(buffer, tagEnd) ? 'audio/mpeg' : '';
    }
    if (mpegFrameLength(buffer, 0)) return 'audio/mpeg';
    return '';
}

function audioFacts(buffer) {
    const mime = audioMime(buffer);
    if (mime === 'audio/wav') return { mime, ext: 'wav', filename: 'neuroyaga.wav' };
    if (mime === 'audio/mpeg') return { mime, ext: 'mp3', filename: 'neuroyaga.mp3' };
    if (mime === 'audio/ogg') return { mime, ext: 'ogg', filename: 'neuroyaga.ogg' };
    if (mime === 'audio/mp4') return { mime, ext: 'm4a', filename: 'neuroyaga.m4a' };
    return null;
}

function sniffMime(kind, buffer) {
    if (buffer.length >= 12 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
    if (buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
    if (kind === 'audio') return audioMime(buffer);
    if (buffer.length >= 12 && buffer.slice(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
    if (kind === 'video') return 'video/mp4';
    return 'image/png';
}

function prepareWork(input) {
    const src = input || {};
    const kind = String(src.kind || '');
    const buffer = src.buffer;
    const max = LIMITS[kind];
    if (!max || !Buffer.isBuffer(buffer) || !buffer.length || buffer.length > max) return null;
    const mime = sniffMime(kind, buffer);
    if (!mime) return null;
    return {
        kind,
        model: String(src.model || '').trim().slice(0, 80),
        prompt: String(src.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 280),
        mime,
        buffer
    };
}

module.exports = { KEEP, LIMITS, sniffMime, audioMime, audioFacts, prepareWork };
