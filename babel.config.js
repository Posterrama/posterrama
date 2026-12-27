module.exports = {
    presets: ['babel-preset-jest'],
    plugins: [
        '@babel/plugin-syntax-optional-chaining',
        '@babel/plugin-syntax-nullish-coalescing-operator',
        '@babel/plugin-transform-export-namespace-from',
        '@babel/plugin-transform-modules-commonjs',
    ],
};
