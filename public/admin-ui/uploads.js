// Sending files to Posterrama: the place to drop them, the progress, and names that are taken.
import { h, icon, button, toast, note, plural, dialog } from './ui.js';
import { post, plain } from './api.js';

/** A place to drop or choose files; dropping works anywhere in `area` */
export function dropZone(area, { title = 'Drop your files here', help, accept, onFiles }) {
    const picker = h('input', {
        type: 'file',
        multiple: true,
        hidden: true,
        accept,
        onChange: () => {
            const picked = [...picker.files];
            picker.value = '';
            onFiles(picked);
        },
    });
    const drop = h(
        'div',
        { class: 'drop' },
        icon('upload'),
        h('div', {}, h('b', {}, title), h('p', { class: 'soft small' }, help)),
        button('Choose files', { go: true, onClick: () => picker.click() }),
        picker
    );
    const over = on => event => {
        if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
        event.preventDefault();
        drop.classList.toggle('over', on);
    };
    area.addEventListener('dragover', over(true));
    area.addEventListener('dragleave', over(false));
    area.addEventListener('drop', event => {
        over(false)(event);
        onFiles([...(event.dataTransfer?.files || [])]);
    });
    return drop;
}

/** Files with these names are there already: 'replace', 'keep' (both) or nothing */
const whenThere = files =>
    dialog({
        title:
            files.length === 1
                ? `“${files[0].name}” is already there`
                : `${plural(files.length, 'file')} are already there`,
        question: true,
        body: () => [
            files.length > 1 &&
                h(
                    'p',
                    { class: 'soft' },
                    files
                        .slice(0, 5)
                        .map(one => one.name)
                        .join(', '),
                    files.length > 5 && ` and ${files.length - 5} more`
                ),
            h(
                'p',
                {},
                'Replace what is there, or keep both? With both, the new one gets a number behind its name.'
            ),
        ],
        foot: close => [
            button('Do not upload', { onClick: () => close() }),
            button('Replace', { onClick: () => close('replace') }),
            button('Keep both', { go: true, onClick: () => close('keep') }),
        ],
    });

/**
 * Upload one file after the other, and say how it went
 * @param {File[]} all
 * @param {{to: string, drop: Element, folder?: (file: File) => string}} options - The address, the
 *   place to drop files (the progress comes below it), and the folder for a file
 */
export async function sendFiles(all, { to, drop, folder }) {
    const failed = [];
    const there = [];
    const meter = h('i', { style: { width: '0' } });
    const said = h('span', {});
    const progress = h(
        'div',
        { class: 'job', role: 'status' },
        said,
        h('div', { class: 'bar' }, meter)
    );
    drop.after(progress);
    const send = async (files, ifExists) => {
        for (const [i, file] of files.entries()) {
            said.textContent = `Uploading ${i + 1} of ${files.length}: ${file.name}`;
            meter.style.width = `${(i / files.length) * 100}%`;
            const data = new FormData();
            // The server picks the folder while it reads the form, so this goes first
            if (folder) data.append('targetDirectory', folder(file));
            data.append('ifExists', ifExists);
            data.append('files', file);
            try {
                await post(to, data);
            } catch (error) {
                if (error.body?.code === 'exists') there.push(file);
                else
                    failed.push(
                        `${file.name}: ${plain(error.body?.errors?.[0]?.error || '') || error.message}`
                    );
            }
        }
    };
    await send(all, 'ask');
    let skipped = 0;
    if (there.length) {
        const twice = there.splice(0);
        const what = await whenThere(twice);
        if (what) await send(twice, what);
        else skipped = twice.length;
    }
    progress.remove();
    const done = all.length - failed.length - skipped;
    if (done) toast(`${plural(done, 'file')} uploaded`);
    if (failed.length) {
        const problem = note(
            h(
                'div',
                {},
                `${plural(failed.length, 'file')} not uploaded.`,
                failed.slice(0, 5).map(line => h('div', {}, line))
            ),
            { kind: 'bad', action: button('Close', { onClick: () => problem.remove() }) }
        );
        drop.after(problem);
    }
}
