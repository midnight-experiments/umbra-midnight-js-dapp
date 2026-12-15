// The page is built in later steps; this entry only proves the project builds.
const app = document.querySelector<HTMLElement>("#app");
if (app !== null) app.dataset["ready"] = "true";
