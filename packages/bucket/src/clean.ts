// Photos and videos without what the camera wrote in them, its position above all. Its own entry point, so a worker that
// cleans files loads nothing else of the package.

export { jpegCameraData, stripJpeg } from './stripJpeg';
export { NOT_CLEANED, mp4CameraData, mp4Time, stripMp4 } from './mp4';
