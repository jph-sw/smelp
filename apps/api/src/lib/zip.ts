import { crc32, deflateRawSync } from "node:zlib";

type Entry = {
	name: Uint8Array;
	crc: number;
	size: number;
	compressedSize: number;
	offset: number;
	time: number;
	date: number;
};

const MAX_16 = 0xffff;
const MAX_32 = 0xffffffff;

function dosDateTime(at: Date) {
	const year = Math.min(Math.max(at.getUTCFullYear(), 1980), 2107);
	return {
		time:
			(at.getUTCHours() << 11) |
			(at.getUTCMinutes() << 5) |
			(at.getUTCSeconds() >> 1),
		date:
			((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
	};
}

/**
 * Writes a zip a file at a time, so a caller can stream it: each `file` returns
 * that file's bytes and `end` returns the central directory. Only the directory
 * (a few dozen bytes per file) is kept until the end. Falls back to zip64 past
 * 65,535 files or 4 GiB.
 */
export function zipWriter() {
	const entries: Entry[] = [];
	const encoder = new TextEncoder();
	let offset = 0;

	return {
		file(name: string, content: string | Uint8Array, modified: Date) {
			const data =
				typeof content === "string" ? encoder.encode(content) : content;
			const compressed = deflateRawSync(data);
			const entry: Entry = {
				name: encoder.encode(name),
				crc: crc32(data),
				size: data.length,
				compressedSize: compressed.length,
				offset,
				...dosDateTime(modified),
			};
			entries.push(entry);
			const header = new Uint8Array(30 + entry.name.length);
			const view = new DataView(header.buffer);
			view.setUint32(0, 0x04034b50, true);
			view.setUint16(4, 20, true); // version needed
			view.setUint16(6, 0x0800, true); // names are UTF-8
			view.setUint16(8, 8, true); // deflate
			view.setUint16(10, entry.time, true);
			view.setUint16(12, entry.date, true);
			view.setUint32(14, entry.crc, true);
			view.setUint32(18, entry.compressedSize, true);
			view.setUint32(22, entry.size, true);
			view.setUint16(26, entry.name.length, true);
			header.set(entry.name, 30);
			offset += header.length + compressed.length;
			const bytes = new Uint8Array(header.length + compressed.length);
			bytes.set(header);
			bytes.set(compressed, header.length);
			return bytes;
		},

		end() {
			const parts: Uint8Array[] = [];
			const directoryOffset = offset;
			for (const entry of entries) {
				const zip64 = entry.offset >= MAX_32;
				const extra = zip64 ? 12 : 0;
				const header = new Uint8Array(46 + entry.name.length + extra);
				const view = new DataView(header.buffer);
				view.setUint32(0, 0x02014b50, true);
				view.setUint16(4, (3 << 8) | 45, true); // made by Unix, zip 4.5
				view.setUint16(6, zip64 ? 45 : 20, true);
				view.setUint16(8, 0x0800, true);
				view.setUint16(10, 8, true);
				view.setUint16(12, entry.time, true);
				view.setUint16(14, entry.date, true);
				view.setUint32(16, entry.crc, true);
				view.setUint32(20, entry.compressedSize, true);
				view.setUint32(24, entry.size, true);
				view.setUint16(28, entry.name.length, true);
				view.setUint16(30, extra, true);
				view.setUint32(38, 0o100644 << 16, true); // a regular file, rw-r--r--
				view.setUint32(42, zip64 ? MAX_32 : entry.offset, true);
				header.set(entry.name, 46);
				if (zip64) {
					const at = 46 + entry.name.length;
					view.setUint16(at, 0x0001, true);
					view.setUint16(at + 2, 8, true);
					view.setBigUint64(at + 4, BigInt(entry.offset), true);
				}
				parts.push(header);
				offset += header.length;
			}
			const directorySize = offset - directoryOffset;
			const zip64 =
				entries.length > MAX_16 ||
				directoryOffset >= MAX_32 ||
				directorySize >= MAX_32;
			if (zip64) {
				const record = new Uint8Array(56 + 20);
				const view = new DataView(record.buffer);
				view.setUint32(0, 0x06064b50, true);
				view.setBigUint64(4, 44n, true);
				view.setUint16(12, (3 << 8) | 45, true);
				view.setUint16(14, 45, true);
				view.setBigUint64(24, BigInt(entries.length), true);
				view.setBigUint64(32, BigInt(entries.length), true);
				view.setBigUint64(40, BigInt(directorySize), true);
				view.setBigUint64(48, BigInt(directoryOffset), true);
				// The locator, pointing back at the record above.
				view.setUint32(56, 0x07064b50, true);
				view.setBigUint64(64, BigInt(offset), true);
				view.setUint32(72, 1, true);
				parts.push(record);
			}
			const end = new Uint8Array(22);
			const view = new DataView(end.buffer);
			view.setUint32(0, 0x06054b50, true);
			view.setUint16(8, Math.min(entries.length, MAX_16), true);
			view.setUint16(10, Math.min(entries.length, MAX_16), true);
			view.setUint32(12, Math.min(directorySize, MAX_32), true);
			view.setUint32(16, Math.min(directoryOffset, MAX_32), true);
			parts.push(end);
			return Buffer.concat(parts);
		},
	};
}
