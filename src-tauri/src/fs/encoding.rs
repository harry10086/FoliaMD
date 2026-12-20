use chardetng::EncodingDetector;
use encoding_rs::Encoding;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum LineEnding {
    Lf,
    Crlf,
}

impl LineEnding {
    pub fn as_str(&self) -> &'static str {
        match self {
            LineEnding::Lf => "LF",
            LineEnding::Crlf => "CRLF",
        }
    }

    pub fn from_label(label: &str) -> Self {
        if label.eq_ignore_ascii_case("CRLF") {
            LineEnding::Crlf
        } else {
            LineEnding::Lf
        }
    }
}

#[derive(Debug, Clone)]
pub struct DecodedText {
    pub content: String,
    pub encoding: String,
    pub has_bom: bool,
    pub line_ending: LineEnding,
    pub hash: String,
}

pub fn hash_bytes(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

pub fn detect_line_ending(text: &str) -> LineEnding {
    if let Some(idx) = text.find('\n') {
        if idx > 0 && text.as_bytes()[idx - 1] == b'\r' {
            return LineEnding::Crlf;
        }
        return LineEnding::Lf;
    }
    #[cfg(target_os = "windows")]
    {
        LineEnding::Crlf
    }
    #[cfg(not(target_os = "windows"))]
    {
        LineEnding::Lf
    }
}

/// Strip `\r` bytes that immediately precede `\n` in-place (valid UTF-8 preserving).
fn strip_crlf_in_place(bytes: &mut Vec<u8>) {
    let mut read = 0usize;
    let mut write = 0usize;
    let len = bytes.len();
    while read < len {
        let b = bytes[read];
        if b == b'\r' && read + 1 < len && bytes[read + 1] == b'\n' {
            read += 1;
            continue;
        }
        bytes[write] = b;
        write += 1;
        read += 1;
    }
    bytes.truncate(write);
}

pub fn decode_bytes_owned(bytes: Vec<u8>) -> DecodedText {
    let hash = hash_bytes(&bytes);

    // Fast zero-copy path for plain UTF-8 (no BOM)
    if !bytes.starts_with(&[0xEF, 0xBB, 0xBF])
        && !bytes.starts_with(&[0xFF, 0xFE])
        && !bytes.starts_with(&[0xFE, 0xFF])
    {
        match String::from_utf8(bytes) {
            Ok(mut text) => {
                let line_ending = detect_line_ending(&text);
                if line_ending == LineEnding::Crlf || text.as_bytes().contains(&b'\r') {
                    // Only rewrite if `\r\n` actually appears
                    let has_crlf = text.as_bytes().windows(2).any(|w| w == b"\r\n");
                    if has_crlf {
                        let mut v = text.into_bytes();
                        strip_crlf_in_place(&mut v);
                        // Safe because stripping ASCII `\r` before `\n` preserves valid UTF-8
                        text = unsafe { String::from_utf8_unchecked(v) };
                    }
                }
                return DecodedText {
                    content: text,
                    encoding: encoding_rs::UTF_8.name().to_string(),
                    has_bom: false,
                    line_ending,
                    hash,
                };
            }
            Err(e) => {
                // Recover buffer without re-allocating for non-UTF-8 encoding detection
                return decode_non_utf8_slice(e.into_bytes(), hash);
            }
        }
    }

    decode_with_bom_or_detect(bytes, hash)
}

fn decode_with_bom_or_detect(bytes: Vec<u8>, hash: String) -> DecodedText {
    let (encoding, has_bom, slice) = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        (encoding_rs::UTF_8, true, &bytes[3..])
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        (encoding_rs::UTF_16LE, true, &bytes[2..])
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        (encoding_rs::UTF_16BE, true, &bytes[2..])
    } else {
        return decode_non_utf8_slice(bytes, hash);
    };

    let (cow, _, _) = encoding.decode(slice);
    let mut text = cow.into_owned();
    let line_ending = detect_line_ending(&text);
    if text.as_bytes().windows(2).any(|w| w == b"\r\n") {
        let mut v = text.into_bytes();
        strip_crlf_in_place(&mut v);
        text = unsafe { String::from_utf8_unchecked(v) };
    }

    DecodedText {
        content: text,
        encoding: encoding.name().to_string(),
        has_bom,
        line_ending,
        hash,
    }
}

fn decode_non_utf8_slice(bytes: Vec<u8>, hash: String) -> DecodedText {
    // Sample at most the first 64 KB for charset detection — scanning multi-MB files
    // byte-by-byte through chardetng is unnecessary and very slow in debug builds.
    const DETECT_SAMPLE_BYTES: usize = 64 * 1024;
    let sample_len = bytes.len().min(DETECT_SAMPLE_BYTES);
    let mut detector = EncodingDetector::new();
    detector.feed(&bytes[..sample_len], bytes.len() <= sample_len);
    let guessed = detector.guess(None, true);

    let (cow, _, _) = guessed.decode(&bytes);
    let mut text = cow.into_owned();
    let line_ending = detect_line_ending(&text);
    if text.as_bytes().windows(2).any(|w| w == b"\r\n") {
        let mut v = text.into_bytes();
        strip_crlf_in_place(&mut v);
        text = unsafe { String::from_utf8_unchecked(v) };
    }

    DecodedText {
        content: text,
        encoding: guessed.name().to_string(),
        has_bom: false,
        line_ending,
        hash,
    }
}

pub fn decode_bytes(bytes: &[u8]) -> DecodedText {
    decode_bytes_owned(bytes.to_vec())
}

pub fn encode_text(
    content: &str,
    encoding_name: &str,
    has_bom: bool,
    line_ending: LineEnding,
) -> Vec<u8> {
    let prepared = match line_ending {
        LineEnding::Crlf => content.replace("\r\n", "\n").replace('\n', "\r\n"),
        LineEnding::Lf => content.replace("\r\n", "\n"),
    };

    let enc = Encoding::for_label(encoding_name.as_bytes()).unwrap_or(encoding_rs::UTF_8);

    if enc == encoding_rs::UTF_16LE {
        let mut out = Vec::with_capacity(prepared.len() * 2 + 2);
        if has_bom {
            out.extend_from_slice(&[0xFF, 0xFE]);
        }
        for unit in prepared.encode_utf16() {
            out.extend_from_slice(&unit.to_le_bytes());
        }
        return out;
    }
    if enc == encoding_rs::UTF_16BE {
        let mut out = Vec::with_capacity(prepared.len() * 2 + 2);
        if has_bom {
            out.extend_from_slice(&[0xFE, 0xFF]);
        }
        for unit in prepared.encode_utf16() {
            out.extend_from_slice(&unit.to_be_bytes());
        }
        return out;
    }

    let (encoded, _, _) = enc.encode(&prepared);
    let mut out = Vec::with_capacity(encoded.len() + 3);
    if has_bom && enc == encoding_rs::UTF_8 {
        out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    out.extend_from_slice(&encoded);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_utf8_lf() {
        let src = b"# Hello \xE4\xB8\xAD\xE6\x96\x87\nLine 2\n";
        let decoded = decode_bytes(src);
        assert_eq!(decoded.encoding, "UTF-8");
        assert!(!decoded.has_bom);
        assert_eq!(decoded.line_ending, LineEnding::Lf);
        assert_eq!(decoded.content, "# Hello 中文\nLine 2\n");

        let reencoded = encode_text(
            &decoded.content,
            &decoded.encoding,
            decoded.has_bom,
            decoded.line_ending,
        );
        assert_eq!(reencoded, src);
    }

    #[test]
    fn roundtrip_utf8_bom_crlf() {
        let mut src = vec![0xEF, 0xBB, 0xBF];
        src.extend_from_slice("标题\r\n第二行\r\n".as_bytes());
        let decoded = decode_bytes(&src);
        assert_eq!(decoded.encoding, "UTF-8");
        assert!(decoded.has_bom);
        assert_eq!(decoded.line_ending, LineEnding::Crlf);
        assert_eq!(decoded.content, "标题\n第二行\n");

        let reencoded = encode_text(
            &decoded.content,
            &decoded.encoding,
            decoded.has_bom,
            decoded.line_ending,
        );
        assert_eq!(reencoded, src);
    }

    #[test]
    fn roundtrip_gb18030() {
        let text = "中文旧文档内容测试，包含标点符号和数字12345。\r\n第二行测试内容。\r\n";
        let (gb_bytes, _, _) = encoding_rs::GB18030.encode(text);
        let decoded = decode_bytes(&gb_bytes);
        assert_eq!(decoded.content, "中文旧文档内容测试，包含标点符号和数字12345。\n第二行测试内容。\n");
        assert_eq!(decoded.line_ending, LineEnding::Crlf);
        let reencoded = encode_text(
            &decoded.content,
            &decoded.encoding,
            decoded.has_bom,
            decoded.line_ending,
        );
        assert_eq!(reencoded.as_slice(), gb_bytes.as_ref());
    }
}
