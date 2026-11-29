import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const { ParseAtlasFile } = require('../../editor/inspector/assets/texture/parse-atlas');

describe('Spine atlas page attributes', () => {
    let directory: string;
    let error: jest.SpyInstance;

    beforeEach(() => {
        directory = mkdtempSync(join(tmpdir(), 'cocos-atlas-'));
        error = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        error.mockRestore();
        rmSync(directory, { recursive: true, force: true });
    });

    function parse(text: string, parser = new ParseAtlasFile()) {
        const file = join(directory, 'test.atlas');
        writeFileSync(file, text);
        return parser.parse(file);
    }

    test('accepts the scale header reported in #19284', async () => {
        const result = await parse(`Eggs.webp
size: 512, 300
filter: Linear, Linear
scale: 0.7
`);

        expect(result).toEqual({
            'Eggs.webp': { size: [512, 300], filter: ['Linear', 'Linear'], scale: 0.7 },
        });
        expect(error).not.toHaveBeenCalled();
    });

    test('preserves separate page scales and region bounds', async () => {
        const result = await parse(`first.png
size: 512, 300
filter: Linear, Linear
scale: 0.7
egg
bounds: 2, 4, 70, 140

second.webp
size: 256, 256
scale: 0.5
shell
bounds: 3, 6, 20, 40
`);

        expect(result).toEqual({
            'first.png': {
                size: [512, 300], filter: ['Linear', 'Linear'], scale: 0.7,
                egg: { bounds: [2, 4, 70, 140] },
            },
            'second.webp': {
                size: [256, 256], scale: 0.5,
                shell: { bounds: [3, 6, 20, 40] },
            },
        });
        expect(error).not.toHaveBeenCalled();
    });

    test('does not retain scale when parsing another atlas without it', async () => {
        const parser = new ParseAtlasFile();
        await parse('page.png\nsize: 512, 300\nscale: 0.7\n', parser);
        const result = await parse('page.png\nsize: 128, 128\nfilter: Nearest, Nearest\n', parser);

        expect(result).toEqual({
            'page.png': { size: [128, 128], filter: ['Nearest', 'Nearest'] },
        });
        expect(error).not.toHaveBeenCalled();
    });

    test('still reports unrecognized page attributes', async () => {
        await parse('page.png\nsize: 128, 128\nunknown: 1\n');

        expect(error).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith('unknown is not a valid attribute, Please check!');
    });
});
