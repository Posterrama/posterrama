/** The title and year of a film, from the name of its file */
const { titleOfFile } = require('../../lib/file-title');

test.each([
    ['2048 (2016).mp4', '2048', 2016],
    ['Holiday', 'Holiday', null],
    ['Paper.Lantern.2019.1080p.x265.mkv', 'Paper Lantern', 2019],
    // The year in brackets is the year, and the last one otherwise: a title can have one too
    ['Harbour 2049 (2017).mkv', 'Harbour 2049', 2017],
    ['Harbour.2049.2017.2160p.UHD.BluRay.REMUX.HDR.HEVC.DTS-HD.MA.7.1.mkv', 'Harbour 2049', 2017],
    ['2001.Paper.Lanterns.1968.mkv', '2001 Paper Lanterns', 1968],
    ['1923.2019.2160p.mkv', '1923', 2019],
    ['1923.mkv', '1923', null],
    ['Slow Weather 3D 2010 HSBS.mkv', 'Slow Weather', 2010],
    ['Slow Weather [2010] [1080p].mkv', 'Slow Weather', 2010],
    ['[Lamp] Paper Lantern [1080p].mkv', 'Paper Lantern', null],
    ["Paper Lantern (2019) {imdb-tt0000001} {edition-Director's Cut}.mkv", 'Paper Lantern', 2019],
    // Full stops that belong to it
    ['Mr. Paper vs. Lantern (2003).iso', 'Mr. Paper vs. Lantern', 2003],
    // The files of a disc have no name of their own
    ['/mnt/nas/Films/Paper Lantern (2019)/BDMV/index.bdmv', 'Paper Lantern', 2019],
    ['/x/Nine Umbrellas (2021)/BDMV/STREAM/00800.m2ts', 'Nine Umbrellas', 2021],
    ['/x/Nine Umbrellas 2021/VIDEO_TS/VIDEO_TS.IFO', 'Nine Umbrellas', 2021],
    ['C:\\Films\\Paper Lantern (2019).mkv', 'Paper Lantern', 2019],
    // Not an episode
    ['Slow.Weather.2010.4x3.mkv', 'Slow Weather', 2010],
    ['', '', null],
    ['.mkv', '', null],
    [null, '', null],
])('%s', (name, title, year) => {
    expect(titleOfFile(name)).toEqual({ title, year });
});

test.each([
    ['Harbour.Lights.S02E04.Low.Tide.1080p.WEB-DL.mkv', 'Low Tide', null, 2, 4],
    ['Harbour Lights (2015) - S02E04 - Low Tide [WEBDL-1080p].mkv', 'Low Tide', 2015, 2, 4],
    ['Harbour Lights - 2x04 - Low Tide.mkv', 'Low Tide', null, 2, 4],
    ['Harbour.Lights.S01E01E02.mkv', 'Harbour Lights', null, 1, 1],
])('an episode: %s', (name, title, year, season, episode) => {
    expect(titleOfFile(name)).toEqual({ title, year, series: 'Harbour Lights', season, episode });
});

test('a name that was made to be slow is not', () => {
    const start = Date.now();
    for (const part of ['( ', '[', 's1 ', '- ', '1x', '{imdb', 'a.'])
        titleOfFile(part.repeat(20000));
    expect(Date.now() - start).toBeLessThan(1000);
});
