//! Clutch capture engine: one ffmpeg process writes one-second segments to a
//! buffer folder. Clips and recordings are both cut from those segments.
pub mod audio;
pub mod config;
pub mod edit;
pub mod engine;
pub mod export;
pub mod ff;
pub mod segments;
pub mod sys;
