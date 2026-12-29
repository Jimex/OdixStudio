//! Speex sounds as WAV. Older dictionaries have them, and no browser plays them.

use std::io::Cursor;

use ogg::PacketReader;
use oxideav_speex::{SpeexHeader, SpeexStreamDecoder};

/// Longer ones are cut. A pronunciation takes a second or two.
const MAX_SECONDS: usize = 600;

/// The sound of an Ogg Speex file, or `None` when it isn't one.
pub(crate) fn to_wav(data: &[u8]) -> Option<Vec<u8>> {
    // The file may be damaged in ways the decoder doesn't expect.
    std::panic::catch_unwind(|| decode(data)).ok().flatten()
}

fn decode(data: &[u8]) -> Option<Vec<u8>> {
    let mut packets = PacketReader::new(Cursor::new(data));
    let first = packets.read_packet().ok()??;
    let header = SpeexHeader::parse(&first.data).ok()?;
    let mut decoder = SpeexStreamDecoder::for_header(&header).ok()?;
    // Usually the mode's own rate; a file may ask to be played a little faster or slower.
    let rate = if (4000..=96000).contains(&header.rate) { header.rate } else { decoder.output_rate_hz() };
    let stereo = header.nb_channels == 2;
    let max = MAX_SECONDS * rate as usize * if stereo { 2 } else { 1 };
    // Comments, and headers of later versions.
    let mut skip = 1 + header.extra_headers as usize;
    let mut sound: Vec<i16> = Vec::new();
    // A damaged packet ends it: what came before can be heard.
    while let Ok(Some(p)) = packets.read_packet() {
        if p.stream_serial() != first.stream_serial() {
            continue;
        }
        if skip > 0 {
            skip -= 1;
            continue;
        }
        let Ok(pcm) = (if stereo { decoder.decode_packet_stereo_i16(&p.data) } else { decoder.decode_packet_pcm_i16(&p.data) }) else { break };
        sound.extend(pcm);
        if sound.len() >= max {
            sound.truncate(max);
            break;
        }
    }
    (!sound.is_empty()).then(|| wav(&sound, rate, if stereo { 2 } else { 1 }))
}

fn wav(sound: &[i16], rate: u32, channels: u16) -> Vec<u8> {
    let bytes = sound.len() as u32 * 2;
    let mut out = Vec::with_capacity(44 + bytes as usize);
    out.extend(b"RIFF");
    out.extend((36 + bytes).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(channels.to_le_bytes());
    out.extend(rate.to_le_bytes());
    out.extend((rate * channels as u32 * 2).to_le_bytes());
    out.extend((channels * 2).to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(bytes.to_le_bytes());
    sound.iter().for_each(|s| out.extend(s.to_le_bytes()));
    out
}

#[cfg(test)]
mod tests {
    use super::to_wav;

    /// Made up, and written by the original encoder: 1 s at 16 kHz.
    const FILE: &[u8] = include_bytes!("../../../tests/window/speech/ant.spx");

    #[test]
    fn a_file_of_the_original_encoder_is_heard() {
        let wav = to_wav(FILE).unwrap();
        let number = |at: usize| u32::from_le_bytes(wav[at..at + 4].try_into().unwrap());
        assert_eq!((&wav[..4], number(4) as usize, &wav[8..16], number(24), number(40) as usize), (&b"RIFF"[..], wav.len() - 8, &b"WAVEfmt "[..], 16000, wav.len() - 44));
        let sound: Vec<f64> = wav[44..].chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f64).collect();
        assert!((15000..17500).contains(&sound.len()), "{}", sound.len());
        let loud = (sound.iter().map(|s| s * s).sum::<f64>() / sound.len() as f64).sqrt();
        assert!((500.0..12000.0).contains(&loud), "{loud}");
    }

    #[test]
    fn damaged_files_do_no_harm() {
        assert_eq!((to_wav(b""), to_wav(b"OggS"), to_wav(&FILE[..60])), (None, None, None));
        // Cut short, what is there can be heard.
        assert!(to_wav(&FILE[..FILE.len() - 100]).is_none_or(|w| w.len() > 44));
        for i in (0..FILE.len()).step_by(7) {
            let mut f = FILE.to_vec();
            f[i] ^= 0x55;
            to_wav(&f);
            to_wav(&f[..i]);
        }
    }
}
