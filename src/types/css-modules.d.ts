/** Vite gives a CSS module's class names as an object. */
declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}
