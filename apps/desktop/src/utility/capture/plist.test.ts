import { describe, expect, it } from 'vitest';
import { buildPlist, parsePlist } from './plist';

describe('XML plist (usbmuxd subset)', () => {
  it('round-trips dicts, arrays, strings, integers, reals, booleans and data', () => {
    const value = {
      MessageType: 'Connect',
      DeviceID: 7,
      PortNumber: 0x3cba,
      Ratio: 1.5,
      Neg: -3,
      Yes: true,
      No: false,
      Bytes: Uint8Array.from([0, 1, 2, 250]),
      List: [1, 'two', { three: 3 }],
      Escaped: '<a & "b">',
      Empty: {},
    };
    const xml = buildPlist(value);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<key>DeviceID</key><integer>7</integer>');
    expect(xml).toContain('<real>1.5</real>');
    expect(xml).toContain('&lt;a &amp; &quot;b&quot;&gt;');
    expect(parsePlist(xml)).toEqual(value);
  });

  it('parses the pretty-printed form usbmuxd sends (whitespace, DOCTYPE, entities)', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>DeviceList</key>
	<array>
		<dict>
			<key>DeviceID</key>
			<integer>3</integer>
			<key>MessageType</key>
			<string>Attached</string>
			<key>Properties</key>
			<dict>
				<key>ConnectionType</key>
				<string>USB</string>
				<key>SerialNumber</key>
				<string>0000-&#65;BC</string>
				<key>Data</key>
				<data>
				AAEC
				</data>
				<key>Empty</key>
				<string/>
			</dict>
		</dict>
	</array>
</dict>
</plist>
`;
    expect(parsePlist(xml)).toEqual({
      DeviceList: [
        {
          DeviceID: 3,
          MessageType: 'Attached',
          Properties: {
            ConnectionType: 'USB',
            SerialNumber: '0000-ABC',
            Data: Uint8Array.from([0, 1, 2]),
            Empty: '',
          },
        },
      ],
    });
  });

  it('rejects malformed input', () => {
    expect(() => parsePlist('<plist><dict><key>a</key></dict></plist>')).toThrow(/plist/);
    expect(() => parsePlist('<plist><integer>x</integer></plist>')).toThrow(/plist/);
    expect(() => parsePlist('<plist><dict><key>a</key><string>b</dict></plist>')).toThrow(/plist/);
    expect(() => parsePlist('not xml')).toThrow(/plist/);
  });
});
