// Сохранённые результаты генерации для кабинета. В базу попадает только готовый файл,
// не исходное фото пользователя. Слишком большой файл не сохраняем: ответ пользователю при этом остаётся.

const KEEP = 30;
const LIMITS = {
    image: 8 * 1024 * 1024,
    video: 48 * 1024 * 1024,
    audio: 8 * 1024 * 1024
};

function mpegFrame(buffer, offset) {
    if (!buffer || offset < 0 || offset + 4 > buffer.length) return false;
    if (buffer[offset] !== 0xff || (buffer[offset + 1] & 0xe0) !== 0xe0) return false;
    const version = (buffer[offset + 1] >> 3) & 0x03;
    const layer = (buffer[offset + 1] >> 1) & 0x03;
    if (version === 1 || layer === 0) return false;
    const bitrate = (buffer[offset + 2] >> 4) & 0x0f;
    const sample = (buffer[offset + 2] >> 2) & 0x03;
    return bitrate !== 0 && bitrate !== 15 && sample !== 3;
}

function id3End(buffer) {
    if (!buffer || buffer.length < 10) return 0;
    if (buffer.slice(0, 3).toString('ascii') !== 'ID3') return 0;
    const major = buffer[3];
    if (major < 2 || major > 4) return 0;
    const sizeBytes = [buffer[6], buffer[7], buffer[8], buffer[9]];
    if (sizeBytes.some(item => item & 0x80)) return 0;
    const size = (sizeBytes[0] << 21) | (sizeBytes[1] << 14) | (sizeBytes[2] << 7) | sizeBytes[3];
    return 10 + size;
}

function wavAudio(buffer) {
    if (!buffer || buffer.length < 44) return false;
    if (buffer.slice(0, 4).toString('ascii') !== 'RIFF' || buffer.slice(8, 12).toString('ascii') !== 'WAVE') return false;
    let offset = 12;
    let fmt = false;
    let data = false;
    while (offset + 8 <= buffer.length) {
        const id = buffer.slice(offset, offset + 4).toString('ascii');
        const size = buffer.readUInt32LE(offset + 4);
        if (id === 'fmt ') {
            if (size < 16 || offset + 24 > buffer.length) return false;
            const format = buffer.readUInt16LE(offset + 8);
            const channels = buffer.readUInt16LE(offset + 10);
            const rate = buffer.readUInt32LE(offset + 12);
            const known = format === 1 || format === 3 || format === 6 || format === 7 || format === 0xfffe;
            if (!known || channels < 1 || channels > 8 || rate < 8000 || rate > 384000) return false;
            fmt = true;
        } else if (id === 'data') {
            data = true;
        }
        if (fmt && data) return true;
        const step = 8 + size + (size & 1);
        if (step < 8 || offset + step < offset) return false;
        offset += step;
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
    const tagEnd = id3End(buffer);
    if (tagEnd >= 10) {
        if (tagEnd < buffer.length) return mpegFrame(buffer, tagEnd) ? 'audio/mpeg' : '';
        return 'audio/mpeg';
    }
    if (mpegFrame(buffer, 0)) return 'audio/mpeg';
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
