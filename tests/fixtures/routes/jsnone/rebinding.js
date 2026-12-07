export let load = () => ({ turn: 'first' });

export const rebind = () => {
    load = () => ({ turn: 'second' });
};
